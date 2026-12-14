"""Build independently installable model ZIPs and their verified download catalog."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile
from urllib.parse import quote

from archive import download, digest

ROOT = Path(__file__).resolve().parent


def split_weights(source, destination, prefix):
    """Remove one namespace, preserving every tensor including all output heads."""
    import torch
    from safetensors import safe_open
    from safetensors.torch import save_file
    with safe_open(source, framework='pt') as original:
        tensors = {key[len(prefix) + 1:]: original.get_tensor(key)
                   for key in original.keys() if key.startswith(prefix + '.')}
        if not tensors:
            raise ValueError(f'上游权重没有 {prefix} 命名空间')
        save_file(tensors, destination)
        with safe_open(destination, framework='pt') as result:
            if set(result.keys()) != set(tensors):
                raise ValueError(f'{prefix} 拆分后的张量名称不一致')
            for key, value in tensors.items():
                actual = result.get_tensor(key)
                if actual.dtype != value.dtype or actual.shape != value.shape or not torch.equal(actual, value):
                    raise ValueError(f'{prefix}.{key} 拆分后的张量不一致')
    return {'operation': 'strip_namespace', 'prefix': prefix + '.',
            'tensor_count': len(tensors), 'size': destination.stat().st_size, 'sha256': digest(destination)}


def source_file(manifest, source_id, cache):
    spec = manifest['sources'][source_id]
    item, = spec['files']
    return download(item['url'], cache / source_id / item['name'], item['sha256'], item['size'])


def model_files(spec, manifest, cache, model, resolved_sources):
    def shared(identity):
        if identity not in resolved_sources:
            resolved_sources[identity] = source_file(manifest, identity, cache)
        return resolved_sources[identity]
    conversion = None
    if 'split' in spec:
        split = spec['split']
        source = shared(split['source'])
        conversion = split_weights(source, model / 'model.safetensors', split['prefix'])
    for item in spec['files']:
        target = model / item['name']
        if 'from_source' in item:
            source = shared(item['from_source'])
            with zipfile.ZipFile(source) as archive:
                data = archive.read(item['archive_member'])
            if len(data) != item['size'] or hashlib.sha256(data).hexdigest() != item['sha256']:
                raise ValueError(f"上游配置摘要不匹配：{item['name']}")
            target.write_bytes(data)
        else:
            path = download(item.get('url', spec['source']), cache / spec['directory'] / item['name'], item['sha256'], item['size'])
            # Large unmodified weights are read directly from cache when writing the ZIP.
            yield path, item['name']
    if conversion:
        yield model / 'model.safetensors', 'model.safetensors'
    source_record = {**spec, 'conversion': conversion}
    if 'split' in spec:
        source_record['upstream'] = manifest['sources'][spec['split']['source']]
    (model / 'SOURCE.json').write_text(json.dumps(source_record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    (model / 'NOTICE.txt').write_text(
        f"Source: {spec['source']}\nLicense: {spec['license']}\n{spec['license_url']}\n" +
        (f"Extracted {spec['split']['prefix']}.* from Karatimer v2.0; removed this namespace only.\n"
         'Tensor names, shapes, dtypes and values verified after extraction.\n' if conversion else
         'Original model weights and configuration are redistributed unchanged.\n'), encoding='utf-8')
    declaration = spec.get('declaration')
    if declaration is None and spec.get('package_id') == 'mms-fa':
        declaration = {'type': 'torchaudio-mms-fa', 'weights': 'model.pt'}
    if declaration:
        (model / 'alignment-model.json').write_text(json.dumps(declaration) + '\n', encoding='utf-8')
    for path in model.iterdir():
        if path.name != 'model.safetensors' or not conversion:
            yield path, path.name


def build(output, cache, *, release_base=None, families=None):
    output.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    manifest = json.loads((ROOT / 'models.json').read_text(encoding='utf-8'))
    results, packages = [], []
    resolved_sources = {}
    for family, spec in manifest.items():
        if not isinstance(spec, dict) or 'directory' not in spec or families is not None and family not in families:
            continue
        name = spec['directory']
        archive = output / (name + '.zip')
        partial = archive.with_suffix('.zip.partial')
        try:
            with tempfile.TemporaryDirectory(dir=cache) as work:
                model = Path(work) / name
                model.mkdir()
                # Materialize before ZIP writing so a failed source never produces an asset.
                files = list(model_files(spec, manifest, cache, model, resolved_sources))
                if family == 'mms_fa' and not (model / 'alignment-model.json').exists():
                    declaration = model / 'alignment-model.json'
                    declaration.write_text('{"type":"torchaudio-mms-fa","weights":"model.pt"}\n')
                    files.append((declaration, declaration.name))
                with zipfile.ZipFile(partial, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as target:
                    for path, relative in files:
                        target.write(path, name + '/' + relative)
                unpacked = sum(path.stat().st_size for path, _ in files)
                required = [relative for _, relative in files]
            partial.replace(archive)
        finally:
            partial.unlink(missing_ok=True)
        result = {'file': archive.name, 'size': archive.stat().st_size, 'sha256': digest(archive)}
        results.append(result)
        packages.append({'distribution':'studio', 'id': spec.get('package_id', family), 'category': spec.get('category', 'alignment'),
                         'name': spec.get('name', name), 'version': spec.get('version', '1'),
                         'directory': name, 'file': archive.name, 'size': result['size'], 'sha256': result['sha256'],
                         'unpacked_size': unpacked, 'required_files': required,
                         'url': f'{release_base.rstrip("/")}/{archive.name}' if release_base else None,
                         'source': spec['source'], 'license': spec['license']})
    packages.extend(manifest.get('external_downloads', []))
    (output / 'model-downloads.json').write_text(json.dumps({'schema': 2, 'packages': packages}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(results, indent=2))
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--release-base')
    parser.add_argument('--release-tag')
    parser.add_argument('--repository')
    parser.add_argument('--families', nargs='+')
    args = parser.parse_args()
    base = args.release_base
    if args.release_tag:
        if not args.repository: parser.error('--release-tag 需要 --repository')
        base = f'https://github.com/{args.repository}/releases/download/{quote(args.release_tag,safe="")}'
    build(args.output.resolve(), args.cache.resolve(), release_base=base, families=args.families)
