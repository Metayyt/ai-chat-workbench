"""Build a reproducible unpacked folder and ZIP. No runtime dependencies."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
src = root / 'extension'
dist = root / 'dist'
folder = dist / 'ai-chat-workbench'
version = json.loads((src / 'manifest.json').read_text())['version']
assert version == json.loads((root / 'package.json').read_text())['version']
if folder.exists():
    shutil.rmtree(folder)
folder.mkdir(parents=True)
archive = dist / f'ai-chat-workbench-{version}.zip'
with ZipFile(archive, 'w') as z:
    for file in sorted([root / 'LICENSE', *src.iterdir()]):
        if file.name != 'LICENSE' and file.suffix not in {'.js', '.html', '.css', '.json', '.png'}:
            continue
        if file.suffix == '.js':
            subprocess.run(['node', '--check', str(file)], check=True)
        shutil.copyfile(file, folder / file.name)
        info = ZipInfo(file.name)
        info.external_attr = 0o100644 << 16
        z.writestr(info, file.read_bytes(), compress_type=ZIP_DEFLATED)

digest = hashlib.sha256(archive.read_bytes()).hexdigest()
(dist / 'SHA256SUMS.txt').write_text(f'{digest}  {archive.name}\n')
print(archive)
