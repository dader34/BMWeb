#!/usr/bin/env python3
"""Pack B-Sys (E-Sys for the browser) into one zip.

  tools/export/bsys_program_pack.py ESYS_INSTALL HELPER_JARS PSDZDATA MANIFEST OUT.zip

ESYS_INSTALL is an unpacked E-Sys installer (its app folder and its data
folder), HELPER_JARS the output of tools/bsys/build.sh, names.jar
(tools/export/bsys_coding_names.py) and a jakarta/ folder
with JAXB 4 (jakarta.xml.bind-api, jaxb-runtime, jaxb-core, jakarta.activation-api,
angus-activation, as ISTA's PSdZ ships them; the KIS library needs them and
E-Sys's Java 11 edition lacks them), PSDZDATA a psdzdata
folder, MANIFEST the mirrors' list of every psdzdata file (path ->
[sha256, size, pack, offset, length]). The page fetches the zip from the mirrors as
esys/<version>/program-<n>.zip and keeps its files in the browser. A changed
pack needs a new <n>, here and in the page (PROGRAM_PACK in
app/renderer/bsys/main.mjs).

In the zip:
  classpath.txt   the jars in the order Java searches them
  lib/, helper/   the jars
  home/           what the page copies into the storage Java can write:
                  E-Sys's settings, its working folder, and its data folder
  psdzdata/       the series data E-Sys reads at every start
  psdz-index.json every series data file on the mirrors: {packs, tree}; in
                  the tree a folder is an object of its entries and a file is
                  [size, pack number, offset, length]
"""
import glob
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile

# E-Sys's own jar folders, in its start script's order
JAR_FOLDERS = ('3rd-party', 'PsdZ', 'UUID', 'environment', 'estcm', '', 'fs',
               'odxchecker', 'odxchecker/odx201/lib', 'xml')
# a Java agent the start script only names for TLS debugging
LEFT_OUT = ('extract-tls-secrets',)
# settings changed from the installer's: where the data is, English, no
# checks or questions that do not apply in a browser, a maximised window
SETTINGS = {
    'Path.Home': '/files/data',
    'Path.PsdzHome': '/files/data',
    'language': 'en',
    'skipJavaVersionCheck': 'true',
    'FirstRunAfterInstallation': 'false',
    'Extract.tls.secrets': 'false',
    'message.hide.G260': 'true',
    'message.hide.G172': 'true',
    'frame_extended_state': '6',
    # the engine's own HTTP server needs a listener a browser does not have
    'HttpUpdate.Activation': 'false',
}
# the log viewer's folder: where E-Sys writes its logs (Path.Home/Logs)
LOG_FOLDER = '<path>/files/data/Logs</path>'
# the series data E-Sys reads at every start (its tables, and each series'
# own tables); the rest is fetched when opened
SEED = ('mapping', 'security', 'extLibs', 'mainseries/*/*/mapping', 'mainseries/*/*/*.*',
        'mainseries/*/*/odx/src/odx-c', 'mainseries/*/*/odx/src/odx-v')
# series data jars rewritten for the browser's Java (tools/bsys/patch/Defaults.java)
REWRITTEN = ('extLibs/kis.jar',)
DEFAULTS_TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bsys', 'patch', 'Defaults.java')


def settings(text):
    """The installer's settings with SETTINGS applied; a key it lacks is added."""
    left = dict(SETTINGS)
    out = []
    for line in text.splitlines():
        key = line.split('=', 1)[0]
        if '=' in line and key in left:
            line = f'{key}={left.pop(key)}'
        out.append(line)
    out += [f'{k}={v}' for k, v in left.items()]
    return '\n'.join(out) + '\n'


def files_under(root):
    for folder, _, names in os.walk(root):
        for name in sorted(names):
            yield os.path.join(folder, name)


def index(manifest):
    """The manifest as a folder tree, without the checksums."""
    packs, numbers, tree = [], {}, {}
    for path, entry in sorted(json.load(open(manifest))['files'].items()):
        parts = path.split('/')[1:]
        at = tree
        for part in parts[:-1]:
            at = at.setdefault(part, {})
        size = entry[1]
        if len(entry) < 5 or not entry[2]:
            at[parts[-1]] = [size, 0, 0, 0]
            continue
        if entry[2] not in numbers:
            numbers[entry[2]] = len(packs)
            packs.append(entry[2])
        at[parts[-1]] = [size, numbers[entry[2]], entry[3], entry[4]]
    return json.dumps({'packs': packs, 'tree': tree}, separators=(',', ':'))


def main():
    if len(sys.argv) != 6:
        sys.exit(__doc__)
    install, helpers, psdzdata, manifest, out = sys.argv[1:]
    app = os.path.join(install, 'app')
    data = next(d for d in glob.glob(os.path.join(install, '*')) if os.path.isdir(os.path.join(d, 'psdzdata')))
    classpath = ['helper/patch.jar', 'helper/standin.jar']
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for name in ('patch.jar', 'standin.jar'):
            z.write(os.path.join(helpers, name), 'helper/' + name)
        for folder in JAR_FOLDERS:
            for jar in sorted(glob.glob(os.path.join(app, 'lib', folder, '*.jar'))):
                if any(word in jar for word in LEFT_OUT):
                    continue
                name = 'lib/' + os.path.relpath(jar, os.path.join(app, 'lib')).replace(os.sep, '/')
                z.write(jar, name)
                classpath.append(name)
        for jar in sorted(glob.glob(os.path.join(helpers, 'jakarta', '*.jar'))):
            name = 'lib/jakarta/' + os.path.basename(jar)
            z.write(jar, name)
            classpath.append(name)
        # last: only the names are read from it, never a class
        z.write(os.path.join(helpers, 'names.jar'), 'helper/names.jar')
        classpath.append('helper/names.jar')
        z.writestr('classpath.txt', '\n'.join(classpath) + '\n')
        for path in files_under(os.path.join(app, 'config')):
            name = 'home/esys/' + os.path.relpath(path, app).replace(os.sep, '/')
            if name.endswith('/Esys.properties'):
                z.writestr(name, settings(open(path, encoding='latin-1').read()))
            elif name.endswith('/logconfigs.xml'):
                text = open(path, encoding='utf-8').read()
                z.writestr(name, re.sub(r'<path>[^<]*</path>', LOG_FOLDER, text, count=1))
            else:
                z.write(path, name)
        env = os.path.join(app, 'lib', 'environment')
        for name in sorted(os.listdir(env)):
            if not name.endswith(('.jar', '.dll')):
                z.write(os.path.join(env, name), 'home/esys/lib/environment/' + name)
        for folder, _, names in os.walk(data):
            rel = os.path.relpath(folder, data).replace(os.sep, '/')
            if rel == 'psdzdata':
                # the folder itself; what is in it comes from the mirrors
                z.writestr('home/data/psdzdata/', '')
            if rel == 'psdzdata' or rel.startswith('psdzdata/'):
                continue
            if rel != '.':
                z.writestr(f'home/data/{rel}/', '')
            for name in sorted(names):
                z.write(os.path.join(folder, name), f'home/data/{rel}/{name}'.replace('/./', '/'))
        seeded = sorted(p for part in SEED for p in glob.glob(os.path.join(psdzdata, part)))
        for found in seeded:
            for path in [found] if os.path.isfile(found) else files_under(found):
                rel = os.path.relpath(path, psdzdata).replace(os.sep, '/')
                if rel in REWRITTEN:
                    with tempfile.TemporaryDirectory() as tmp:
                        made = os.path.join(tmp, os.path.basename(path))
                        subprocess.run(['java', '--enable-preview', '--source', '23', DEFAULTS_TOOL, path, made], check=True)
                        z.write(made, 'psdzdata/' + rel)
                    continue
                z.write(path, 'psdzdata/' + rel)
        z.writestr('psdz-index.json', index(manifest))
        count = len(z.namelist())
    print(f'{out}: {count} entries, {os.path.getsize(out) >> 20} MB')


if __name__ == '__main__':
    main()
