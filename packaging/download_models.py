"""Install verified release models from the same catalog used by Studio settings."""
import json
from pathlib import Path
import sys

# Source checkout and portable package share the same installer source file.
sys.path.insert(0,str(Path(__file__).resolve().parent))
source_server = Path(__file__).resolve().parents[1] / 'server'
if Path(__file__).resolve().parent.name == 'packaging': sys.path.insert(0,str(source_server))
from model_installation import extract_model, install_verified, validate_layout, InstallCancelled


def install(root, package):
    defaults={'alignment':'models','vocal':'vocal-models','pitch':'pitch-models'}
    settings=root/'data/settings.json'
    values=json.loads(settings.read_text(encoding='utf-8'))['values'] if settings.is_file() else {}
    custom=values.get(package['category']+'.models_dir')
    if custom:
        custom_path=Path(custom)
        directory=custom_path if custom_path.is_absolute() else (root/custom_path).resolve()
    else:
        directory=root/defaults[package['category']]
    target=directory/package['directory']
    if target.is_dir() and all((target/f).is_file() and (target/f).stat().st_size for f in package['required_files']):
        validate_layout(package,target)
        print(f'已存在：{target}')
        return
    def progress(stage,received):
        if stage=='downloading':print(f'\r已下载 {received/1024**2:.1f} / {package["size"]/1024**2:.1f} MB',end='',flush=True)
    install_verified(package,directory,progress=progress)
    print(f'\n安装完成：{target}')


def menu(root, config, category='alignment'):
    packages=[p for p in config['packages'] if p['category']==category and p.get('url') and not p.get('bundled')]
    failures=set()
    while True:
        print('\n请选择模型：')
        for i,p in enumerate(packages,1): print(f'{i}. {p["name"]} {p["version"]} ({p["size"]/1024**2:.1f} MB)')
        print('A. 全部下载\n0. 退出')
        choice=input('> ').strip().lower()
        if choice=='0':return int(bool(failures))
        if choice=='a':selected=packages
        elif choice.isdigit() and 1<=int(choice)<=len(packages):selected=[packages[int(choice)-1]]
        else:continue
        for package in selected:
            try:
                install(root,package)
                failures.discard(package['id'])
            except Exception as error:
                failures.add(package['id'])
                print(f'{package["name"]} 安装失败：{error}；可处理后重试。')
        print('请在设置的模型管理中刷新。')


def main(category):
    root=Path(__file__).resolve().parent
    try:
        config=json.loads((root/'model-downloads.json').read_text(encoding='utf-8'))
        return menu(root,config,{'align':'alignment','vocal':'vocal','pitch':'pitch'}[category])
    except (KeyboardInterrupt,EOFError,InstallCancelled):
        print('\n已取消，已完成的模型保留。')
    except Exception as error:
        print(f'无法下载模型：{error}；可重新运行重试。')
        return 1
    return 0
