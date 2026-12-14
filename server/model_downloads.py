"""Application-wide serial model downloads, independent of project compute jobs."""
from contextlib import contextmanager
import errno
import json
from pathlib import Path
import queue
import re
import threading
import urllib.error
import uuid
import zipfile

from .alignment_models import DEFAULT_PACKAGES, model_snapshot
from .model_installation import install_verified, InstallCancelled

ACTIVE = {'queued','downloading','verifying','extracting','installing'}
CATEGORIES = ('alignment','vocal','pitch')


class ModelDownloads:
    def __init__(self, catalogs, package_root, *, can_install=True, refresh=lambda:None, device=lambda:'cpu', manifest=None):
        self.catalogs, self.package_root = catalogs, package_root
        self.refresh, self.device = refresh, device
        self.reason = None
        if manifest is None:
            path = package_root/'model-downloads.json' if package_root else None
            if path and path.is_file():
                manifest = json.loads(path.read_text(encoding='utf-8'))
            else:
                # A deployment without a release catalog can still show verified upstream resources.
                source_path = Path(__file__).resolve().parents[1]/'packaging/models.json'
                source = json.loads(source_path.read_text(encoding='utf-8')) if source_path.is_file() else {}
                manifest = {'schema':2,'packages':[
                    {'id':s['package_id'],'name':s['name'],'category':s['category'],'directory':s['directory'],
                     'version':s['version'],'size':None,'unpacked_size':None,'url':None,'source':s['source'],'license':s['license']}
                    for s in source.values() if isinstance(s,dict) and 'package_id' in s
                ] + source.get('external_downloads',[])}
                self.reason = '发行清单未随程序提供，请手动安装或使用完整便携包'
        if manifest['schema'] != 2:
            raise ValueError('模型下载清单版本无效')
        entries = manifest['packages']
        if len({p['id'] for p in entries}) != len(entries): raise ValueError('模型下载清单包含重复 ID')
        for p in entries:
            if p['category'] not in CATEGORIES or p['directory'] in ('','.','..') or Path(p['directory']).name != p['directory'] or any(c in p['directory'] for c in ('\\',':')):
                raise ValueError(f"模型下载清单目录或类别无效：{p['id']}")
            if p.get('url') and not p.get('bundled') and (type(p['size']) is not int or p['size'] <= 0 or type(p['unpacked_size']) is not int or p['unpacked_size'] < 0 or not re.fullmatch('[a-f0-9]{64}',p['sha256'])):
                raise ValueError(f"模型下载清单大小或摘要无效：{p['id']}")
        order = ('karatimer-romajiasr','karatimer-nest','nextfire','mms-fa','demucs','bs-karaoke','game-small','game-medium','game-large')
        entries = sorted(entries,key=lambda p:(order.index(p['id']) if p['id'] in order else len(order),p['id']))
        self.packages = {p['id']:p for p in entries}
        self.can_install = bool(package_root and can_install and self.reason is None)
        if not package_root or not can_install:
            self.reason = '此服务的模型目录由部署管理，请联系管理员或手动安装'
        self.lock = threading.RLock()
        self.tasks = {}
        self.pending = queue.Queue()
        self.thread = None
        self.closed = False

    def scan(self, category, refresh=False):
        catalog = self.catalogs[category]
        return catalog.scan(self.device(), refresh) if category == 'pitch' else catalog.scan(refresh)

    def installed(self, package, scanned):
        identity = package['id']
        for item in scanned['items']:
            if item['status'] != 'ready': continue
            match = item.get('package_id') == identity if package['category'] == 'alignment' else item['id'] == ('GAME-1.0-' + identity[5:] if identity.startswith('game-') else identity)
            if identity == 'mms-fa': match |= item['type'] == 'torchaudio-mms-fa'
            if match: return True
        return False

    def package_status(self, package, scanned):
        if self.installed(package, scanned): return {'status':'installed','reason':None}
        directory = self.catalogs[package['category']].directory()
        target = directory/package['directory'] if directory else None
        if target:
            try:
                occupied = target.is_symlink() or target.exists() and (not target.is_dir() or any(target.iterdir()))
            except OSError as exc:
                detail = str(exc) if self.package_root is not None else (exc.strerror or type(exc).__name__)
                return {'status':'invalid','reason':f'目标目录无法读取，请检查权限后重试：{detail}'}
            if occupied:
                error = next((i.get('reason') for i in scanned['items'] if i.get('directory_name',i['name']) == package['directory'] and i['status'] != 'ready'), None)
                return {'status':'invalid','reason':error or '目标目录已有文件，但模型未通过检查；请检查或移走后重试'}
        return {'status':'missing','reason':None}

    def snapshot(self, refresh=False):
        with self.lock:
            scanned = {category:self.scan(category, refresh=refresh) for category in CATEGORIES}
            tasks = [self.public(t) for t in self.tasks.values()]
            editable = self.package_root is not None
            return {'can_install':self.can_install,'reason':self.reason,'default_package_ids':list(DEFAULT_PACKAGES),
                    'recommended_pitch_package_id':'game-small' if self.device() == 'cpu' else 'game-medium',
                    'groups':[{'id':category,
                               'editable':editable,
                               'directory':str(self.catalogs[category].directory() or '') if editable else '',
                               'target_directory':str(self.catalogs[category].directory().resolve()) if editable and self.catalogs[category].directory() else '',
                               'busy':any(t['category'] == category and t['status'] in ACTIVE for t in tasks),
                               'packages':[{**p,**self.package_status(p,scanned[category])} for p in self.packages.values() if p['category'] == category]}
                              for category in CATEGORIES], 'tasks':tasks}

    @staticmethod
    def public(task):
        return {k:v for k,v in task.items() if not k.startswith('_')}

    def get(self, identity):
        with self.lock:
            if identity not in self.tasks: raise KeyError('下载任务不存在')
            return self.public(self.tasks[identity])

    def enqueue(self, ids):
        with self.lock:
            if self.closed: raise ValueError('下载服务正在关闭')
            if not self.can_install: raise PermissionError(self.reason)
            categories = {
                self.packages[identity]['category']
                for identity in ids
                if identity in self.packages
                and not self.packages[identity].get('bundled')
                and self.packages[identity].get('url')
                and self.catalogs[self.packages[identity]['category']].directory() is not None
            }
            scanned = {category:self.scan(category, refresh=True) for category in sorted(categories)}
            results = []
            for identity in ids:
                package = self.packages.get(identity)
                if package is None:
                    results.append({'package_id':identity,'status':'failed','error':'模型包 ID 不在发行清单中'}); continue
                if package.get('bundled') or not package.get('url'):
                    results.append({'package_id':identity,'status':'failed','error':'此模型随主包提供或尚无已核验下载，请恢复默认目录或手动导入'}); continue
                category = package['category']
                directory = self.catalogs[category].directory()
                if directory is None:
                    results.append({'package_id':identity,'status':'failed','error':'请先应用模型总目录'}); continue
                target = str(directory.resolve())
                state = self.package_status(package,scanned[category])
                if state['status'] == 'installed':
                    results.append({'package_id':identity,'status':'installed'}); continue
                if state['status'] == 'invalid':
                    results.append({'package_id':identity,'status':'failed','error':state['reason']}); continue
                old = next((t for t in self.tasks.values() if t['package_id'] == identity and t['directory'] == target and t['status'] in ACTIVE),None)
                if old:
                    results.append({'package_id':identity,'status':'already_queued','task_id':old['id']}); continue
                task = {'id':uuid.uuid4().hex,'package_id':identity,'category':category,'directory':target,
                        'status':'queued','received_bytes':0,'total_bytes':package['size'],'error':None,'retryable':False,
                        'can_cancel':True,'_cancel':threading.Event()}
                self.tasks[task['id']] = task
                self.pending.put(task['id'])
                results.append({'package_id':identity,'status':'queued','task_id':task['id']})
            if self.thread is None and not self.pending.empty():
                self.thread = threading.Thread(target=self.worker,daemon=True,name='model-downloads')
                self.thread.start()
            return {'items':results}

    @contextmanager
    def settings_change(self, changes):
        with self.lock:
            categories = [category for category in CATEGORIES if category+'.models_dir' in changes]
            if categories and self.package_root is None: raise ValueError('服务端模型目录由部署配置管理')
            if any(t['category'] in categories and t['status'] in ACTIVE for t in self.tasks.values()):
                raise ValueError('此类模型正在下载或安装，请先完成或取消任务再修改目录')
            yield

    def directory_change(self, category):
        return self.settings_change({category+'.models_dir':None})

    def cancel(self, identity):
        with self.lock:
            task = self.tasks[identity]
            if task['can_cancel']:
                task['_cancel'].set()
                task['can_cancel'] = False
                if task['status'] == 'queued': task.update(status='cancelled',can_cancel=False)
            return self.public(task)

    def validate(self, package, path):
        if package['category'] == 'alignment':
            info = model_snapshot(path)
            if info['package_id'] != package['id']:
                raise ValueError(f"模型包身份不符：{package['name']}")
        elif package['category'] == 'vocal':
            self.catalogs['vocal'].describe(package['id'], path=path)
        else:
            self.catalogs['pitch'].capture('GAME-1.0-' + package['id'][5:], directory=path)

    def worker(self):
        while True:
            identity = self.pending.get()
            if identity is None: return
            task = self.tasks[identity]
            if task['_cancel'].is_set(): continue
            package = self.packages[task['package_id']]
            def progress(status, received):
                with self.lock: task.update(status=status,received_bytes=received)
            def commit():
                with self.lock:
                    if task['_cancel'].is_set(): raise InstallCancelled()
                    current = self.catalogs[task['category']].directory()
                    if current is None or str(current.resolve()) != task['directory']:
                        raise ValueError('模型目录已改变，请重新下载')
                    task.update(status='installing',can_cancel=False)
            try:
                install_verified(package,Path(task['directory']),cancel=task['_cancel'].is_set,
                                 progress=progress,validate=lambda path:self.validate(package,path),commit=commit)
                scanned = self.scan(task['category'], refresh=True)
                if not self.installed(package,scanned): raise ValueError('安装后模型仍不可用，请检查模型目录')
                self.refresh()
                with self.lock: task.update(status='completed',can_cancel=False)
            except InstallCancelled:
                with self.lock: task.update(status='cancelled',can_cancel=False)
            except Exception as exc:
                if task['_cancel'].is_set():
                    with self.lock: task.update(status='cancelled',can_cancel=False)
                    continue
                code = ('directory_conflict' if isinstance(exc,FileExistsError) else 'permission_denied' if isinstance(exc,PermissionError)
                        else 'disk_full' if isinstance(exc,OSError) and exc.errno == errno.ENOSPC
                        else 'network_error' if isinstance(exc,(urllib.error.URLError,TimeoutError,ConnectionError))
                        else 'archive_invalid' if isinstance(exc,zipfile.BadZipFile) else 'validation_failed')
                hint = {'network_error':'网络连接中断或超时，请检查网络后重试', 'permission_denied':'模型目录无法写入，请检查权限或更换目录',
                        'disk_full':'磁盘空间不足，请释放空间或更换模型目录', 'archive_invalid':'模型压缩包损坏，请重新下载'}.get(code)
                message = f'{hint}：{exc}' if hint else str(exc)
                with self.lock: task.update(status='failed',can_cancel=False,retryable=True,error={'code':code,'message':message})

    def close(self):
        with self.lock:
            self.closed = True
            for task in self.tasks.values():
                if task['can_cancel']:
                    task['_cancel'].set()
                    if task['status'] == 'queued':task.update(status='cancelled',can_cancel=False)
            self.pending.put(None)
        if self.thread is not None: self.thread.join(timeout=25)
