#!/usr/bin/env python3
"""Turn BMW's WDS into a wiring bundle the app can open.

    tools/wds_import.py --wds /Volumes/.../WDS\\ BMW/release/us [--chassis E46]

WDS (Wiring Diagram System) is BMW's dealer wiring documentation. Its data:

    <chassis>/tree/<chassis>_wds_us_files.xml   folders + leaves, per car
    svg/sp/SP0000014320.svgz                    a schematic (gzipped SVG)
    zinfo/<id>.htm                              a functional description

The stores are shared across chassis; each car's tree and the documents it
references are packed into one .wiring archive. Diagrams stay SVG (drawn
natively), stored still gzipped and inflated in the renderer. WDS's HTML
wrappers, applet and stylesheets are dropped; descriptions keep their body.
"""

import argparse
import json
import os
import re
import sys
import zipfile

# app chassis id -> WDS directories holding its data
CHASSIS_MAP = {
    'E38': ['e38new', 'e38old'],
    'E39': ['e39new', 'e39old'],
    'E46': ['e46'],
    'E52': ['e52'],
    'E53': ['e53'],
    'E60': ['e60e61'],
    'E63': ['e60e61'],
    'E65': ['e65e66'],
    'E70': ['e70'],
    'E83': ['e83'],
    'E85': ['e85', 'e52'],
    'E87': ['e87'],
    'E89': ['e89', 'e87'],
    'E90': ['e90', 'e87'],   # e90 is a stub pointing at E87
    'F01': ['f01'],
}

# leaf image= code -> document kind
DOC_KIND = {
    '11': 'schematic',
    '13': 'location',
    '15': 'connector',
    '17': 'pins',
    '19': 'specs',
    '21': 'help',
    '23': 'test',
    '25': 'description',
    '27': 'measurement',
}

LEAF_RE = re.compile(
    r'<leaf\s+name="(?P<name>[^"]*)"(?:\s+image="(?P<image>[0-9]+)")?'
    r'(?:\s+link="(?P<link>[^"]*)")?[^>]*>')
FOLDER_RE = re.compile(r'<folder\s+name="(?P<name>[^"]*)"[^>]*>')


def doc_id(link):
    """The document id a leaf link points at, or None."""
    if not link:
        return None
    m = re.search(r'file=([A-Za-z0-9_.-]+?)\.htm', link)
    if m:
        return m.group(1)
    m = re.search(r'/zinfo/([^"/]+?)\.htm', link)
    if m:
        return m.group(1)
    return None


def parse_tree(path):
    """WDS tree XML -> nested {name, kind, doc, children}.

    Regex-based, since the files are not well-formed XML.
    """
    src = open(path, encoding='utf-8', errors='replace').read()
    root = {'name': '', 'children': []}
    stack = [root]
    for tok in re.finditer(r'<folder[^>]*>|</folder>|<leaf[^>]*/?>', src):
        text = tok.group(0)
        if text.startswith('</folder'):
            if len(stack) > 1:
                stack.pop()
        elif text.startswith('<folder'):
            m = FOLDER_RE.match(text)
            node = {'name': (m.group('name') if m else '').strip(), 'children': []}
            stack[-1]['children'].append(node)
            stack.append(node)
        else:
            m = LEAF_RE.match(text)
            if not m:
                continue
            did = doc_id(m.group('link'))
            if not did:
                continue
            stack[-1]['children'].append({
                'name': (m.group('name') or '').strip(),
                'kind': DOC_KIND.get(m.group('image') or '', 'document'),
                'doc': did,
            })
    return root


def collect_docs(node, out):
    """Add every document id reachable from `node` to the set `out`."""
    if 'doc' in node:
        out.add(node['doc'])
    for c in node.get('children', ()):
        collect_docs(c, out)


def clean_description(html, images=None, unsafe=None):
    """Keep only a description's body; collect its images and point them at img/."""
    m = re.search(r'<body[^>]*>(.*?)</body>', html, re.S | re.I)
    body = m.group(1) if m else html
    body = re.sub(r'<script.*?</script>', '', body, flags=re.S | re.I)
    body = re.sub(r'<link[^>]*>', '', body, flags=re.I)
    # rewrite links between WDS documents to the app's scheme
    body = re.sub(r'href="[^"]*?(?:file=)?([A-Za-z0-9_.-]+)\.htm[^"]*"',
                  r'href="#wds/\1"', body, flags=re.I)

    def take(m):
        """Rewrite one image src to `img/<name>`; flag unsafe names."""
        name = m.group(1)
        # accept only a bare file name so it cannot escape the output directory
        if '/' in name or '\\' in name or '..' in name:
            if unsafe is not None:
                unsafe.add(name)
            return m.group(0)
        if images is not None:
            images.add(name)
        return f'src="img/{name}"'
    body = re.sub(r'src="[^"]*?zi_images/([^"]+)"', take, body, flags=re.I)
    return body.strip()


def build(wds_root, app_chassis, wds_dirs, out_dir, quiet=False,
          images_out=None):
    """Pack one chassis' WDS trees into `<out_dir>/<chassis>.wiring`.

    Args:
        wds_root: The WDS release directory.
        app_chassis: App chassis id.
        wds_dirs: WDS folders for this car.
        out_dir: Output directory.
        quiet: No summary line.
        images_out: Write images here as loose files instead.

    Returns:
        The archive path, or None without a tree.
    """
    trees = []
    for d in wds_dirs:
        tdir = os.path.join(wds_root, d, 'tree')
        if not os.path.isdir(tdir):
            continue
        xmls = [f for f in os.listdir(tdir) if f.endswith('_files.xml')]
        if not xmls:
            continue  # stub dir
        trees.append((d, os.path.join(tdir, xmls[0])))
    if not trees:
        return None

    # several trees (by production period) become named top-level folders
    root = {'name': app_chassis, 'children': []}
    for d, xml in trees:
        sub = parse_tree(xml)
        label = {'new': 'Later production', 'old': 'Earlier production'}.get(
            d[3:], d.upper())
        if len(trees) == 1:
            root['children'].extend(sub['children'])
        else:
            root['children'].append({'name': label, 'children': sub['children']})

    wanted = set()
    collect_docs(root, wanted)

    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f'{app_chassis}.wiring')
    kinds = {}
    missing = 0
    images = set()
    unsafe = set()
    with zipfile.ZipFile(out_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for did in sorted(wanted):
            svgz = os.path.join(wds_root, 'svg', 'sp', f'{did}.svgz')
            zinfo = os.path.join(wds_root, 'zinfo', f'{did}.htm')
            if os.path.exists(svgz):
                # already gzipped; store as-is
                with open(svgz, 'rb') as fh:
                    z.writestr(f'svg/{did}.svgz', fh.read(), zipfile.ZIP_STORED)
                kinds['svg'] = kinds.get('svg', 0) + 1
            elif os.path.exists(zinfo):
                html = open(zinfo, encoding='utf-8', errors='replace').read()
                z.writestr(f'doc/{did}.html', clean_description(html, images, unsafe))
                kinds['doc'] = kinds.get('doc', 0) + 1
            else:
                missing += 1

        # referenced images: stored in the archive, or loose in images_out
        img_dir = os.path.join(wds_root, 'zi_images')
        for name in sorted(images):
            src = os.path.join(img_dir, name)
            if not os.path.exists(src):
                continue
            if images_out is not None:
                # folder per lower-cased two-character prefix
                dst = os.path.join(images_out, name[:2].lower(), name)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                if not os.path.exists(dst):
                    with open(src, 'rb') as fh, open(dst, 'wb') as out:
                        out.write(fh.read())
            else:
                with open(src, 'rb') as fh:
                    z.writestr(f'img/{name}', fh.read(), zipfile.ZIP_STORED)
            kinds['img'] = kinds.get('img', 0) + 1

        z.writestr('tree.json', json.dumps(root, ensure_ascii=False,
                                           separators=(',', ':')))
    size = os.path.getsize(out_path) / 1048576
    if not quiet:
        print(f'{app_chassis:6} {size:6.1f} MB  '
              f'{kinds.get("svg", 0):5} diagrams  {kinds.get("doc", 0):5} documents'
              f'  {kinds.get("img", 0):5} images'
              + (f'  ({missing} not in this release)' if missing else '')
              + (f'  ({len(unsafe)} unsafe image names rejected)' if unsafe else ''))
    return out_path


def main():
    """Build the .wiring archive for one or every mapped chassis."""
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--wds', required=True,
                    help='WDS release directory (the one holding svg/, zinfo/ '
                         'and the per-chassis folders)')
    ap.add_argument('--chassis', help='one app chassis id (default: all mapped)')
    ap.add_argument('--out', default='app/renderer/data/wiring',
                    help='output directory for .wiring archives')
    ap.add_argument('--images-out', metavar='DIR',
                    help='write the images HERE as loose files instead of into '
                         'the archives, deduplicated across chassis. For the '
                         'hosted build, which fetches them at runtime because '
                         'a GitHub Pages site may hold only 1 GB and these are '
                         '539 MB on their own. Each image lands under a folder '
                         'named for the first two characters of its name, the '
                         'layout the renderer\'s WIRING_IMG_MIRRORS expects.')
    args = ap.parse_args()

    if not os.path.isdir(os.path.join(args.wds, 'svg', 'sp')):
        sys.exit(f'not a WDS release directory (no svg/sp/): {args.wds}')

    if args.images_out:
        os.makedirs(args.images_out, exist_ok=True)

    todo = ([args.chassis.upper()] if args.chassis
            else sorted(CHASSIS_MAP))
    built = 0
    for ch in todo:
        dirs = CHASSIS_MAP.get(ch)
        if not dirs:
            print(f'{ch}: no WDS data (not in this release)')
            continue
        if build(args.wds, ch, dirs, args.out, images_out=args.images_out):
            built += 1
    print(f'\n{built} chassis written to {args.out}/')


if __name__ == '__main__':
    main()
