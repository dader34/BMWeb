#!/usr/bin/env python3
"""Pack the ETK parts catalogue (etk.sqlite) into per-chassis .etk bundles.

    tools/etk_import.py --db etk.sqlite [--chassis E46] --out data/etk

Each bundle is tree.json plus the diagram images; .hs, .lines and .rules
side files are written beside it.
"""

import argparse
import io
import json
import os
import sqlite3
import sys
import zipfile

try:
    from PIL import Image
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False


def chunked_in(con, sql, ids, chunk=900):
    """Run an IN-list query in chunks and yield the rows; `sql` has one %s."""
    ids = list(ids)
    for i in range(0, len(ids), chunk):
        part = ids[i:i + chunk]
        q = ','.join('?' * len(part))
        yield from con.execute(sql % q, part)


def resolve_names(con, iso='en'):
    """textcode -> display text in language `iso`."""
    names = {}
    for code, text in con.execute(
            "SELECT ben_textcode, ben_text FROM w_ben_gk WHERE ben_iso=?", (iso,)):
        names[code] = text
    return names


def chassis_list(con):
    """Every chassis id that looks like a letter plus digits."""
    ids = []
    for (b,) in con.execute("SELECT DISTINCT baureihe_baureihe FROM w_baureihe"):
        if b and b[0] in 'EFGKIRU' and any(c.isdigit() for c in b):
            ids.append(b)
    return sorted(set(ids))


def to_png(blob, fmt):
    """Image as (bytes, ext) a browser can show; TIF becomes PNG."""
    fmt = (fmt or '').upper()
    if fmt in ('JPG', 'JPEG', 'PNG'):
        return blob, ('jpg' if fmt.startswith('JP') else 'png')
    if fmt == 'TIF' and HAVE_PIL:
        try:
            im = Image.open(io.BytesIO(blob))
            out = io.BytesIO()
            im.save(out, format='PNG')
            return out.getvalue(), 'png'
        except Exception:
            return None, None
    return None, None


def comment_text(con, names, komm_id, cache):
    """One line comment as the catalogue prints it ("+M Sports package")."""
    if komm_id in cache:
        return cache[komm_id]
    pieces = []
    for pos, tc, vz, darst in con.execute(
            "SELECT komm_pos, komm_textcode, komm_vz, komm_darstellung "
            "FROM w_komm WHERE komm_id=? ORDER BY komm_pos", (komm_id,)):
        text = (names.get(tc) or '').strip()
        if not text:
            continue
        if darst == 'N' and vz in ('+', '-'):
            text = vz + text
        pieces.append(text)
    out = ' '.join(pieces)
    cache[komm_id] = out
    return out


def line_conditions(con, btnrs, names):
    """(btnr, line pos) -> that line's validity record.

    Keys: f from, t to (YYYYMM), s steering L/R, a gearbox A/M, k Kat mark,
    c condition letter, n note.
    """
    out = {}
    cache = {}
    for btnr, pos, eins, auslf, bedkez, lenkg, auto, kat, kvor, knach in chunked_in(
            con,
            "SELECT btzeilen_btnr, btzeilen_pos, btzeilen_eins, btzeilen_auslf, "
            "btzeilen_bedkez, btzeilen_lenkg, btzeilen_automatik, btzeilen_kat, "
            "btzeilen_kommvor, btzeilen_kommnach "
            "FROM w_btzeilen WHERE btzeilen_btnr IN (%s)", sorted(btnrs)):
        rec = {}
        if eins:
            rec['f'] = int(eins) // 100
        if auslf:
            rec['t'] = int(auslf) // 100
        if lenkg in ('L', 'R'):
            rec['s'] = lenkg
        if auto in ('A', 'M'):
            rec['a'] = auto
        if kat in ('+', '-'):
            rec['k'] = kat
        if bedkez:
            rec['c'] = str(bedkez)
        notes = [comment_text(con, names, k, cache) for k in (kvor, knach) if k]
        notes = [n for n in notes if n]
        if notes:
            rec['n'] = ' / '.join(notes)
        if rec:
            out[(btnr, pos)] = rec
    return out


def build(con, chassis, names, out_dir, quiet=False):
    """Pack one chassis into <chassis>.etk; returns (diagrams, parts, bytes) or None."""
    # 1. vehicle variants
    variants = []
    mospid_vidx = {}       # mospid -> variant indices (one per type key)
    for mospid, key, model, body, motor, steer, gear, date in con.execute(
            "SELECT fztyp_mospid, fztyp_typschl, fztyp_erwvbez, fztyp_karosserie, "
            "fztyp_motor, fztyp_lenkung, fztyp_getriebe, fztyp_einsatz "
            "FROM w_fztyp WHERE fztyp_baureihe=?", (chassis,)):
        vi = len(variants)
        variants.append({
            'key': key, 'model': model or '', 'body': body or '',
            'motor': motor or '', 'steer': steer or '', 'gear': gear or '',
            'date': date or '',
        })
        mospid_vidx.setdefault(mospid, []).append(vi)
    mospids = list(mospid_vidx.keys())
    if not mospids:
        return None

    # 2. diagrams and the variants each part line fits
    btnrs = set()
    part_rows = {}   # btnr -> { (pos, sachnr): set(variant indices) }
    for btnr, pos, sachnr, mospid in chunked_in(con,
            "SELECT btzeilenv_btnr, btzeilenv_pos, btzeilenv_sachnr, btzeilenv_mospid "
            "FROM w_btzeilen_verbauung WHERE btzeilenv_mospid IN (%s)", mospids):
        btnrs.add(btnr)
        d = part_rows.setdefault(btnr, {})
        s = d.setdefault((pos, sachnr), set())
        for vi in mospid_vidx.get(mospid, ()):
            s.add(vi)
    if not btnrs:
        return None

    # 3. diagram group and image id
    btnr_list = list(btnrs)
    diagrams = {}   # btnr -> {hg, fg, grafikid, textcode}
    for btnr, hg, fg, gid, tc in chunked_in(con,
            "SELECT bildtaf_btnr, bildtaf_hg, bildtaf_fg, bildtaf_grafikid, bildtaf_textc "
            "FROM w_bildtaf WHERE bildtaf_btnr IN (%s)", btnr_list):
        diagrams[btnr] = {'hg': hg, 'fg': fg, 'grafikid': gid, 'textcode': tc}

    # 4a. line validity, plus quantity when not 1
    conds = line_conditions(con, btnr_list, names)
    for key, q in line_quantities(con, mospids, btnrs).items():
        conds.setdefault(key, {})['q'] = q
    sups = part_supplements(con, all_sachnr)

    # 4. callout numbers per line
    callouts = {}
    for btnr, pos, callout in chunked_in(con,
            "SELECT btzeilen_btnr, btzeilen_pos, btzeilen_bildposnr "
            "FROM w_btzeilen WHERE btzeilen_btnr IN (%s)", btnr_list):
        callouts[(btnr, pos)] = callout

    # 5. part names and the 4-digit group prefix of the full part number
    all_sachnr = {s for rows in part_rows.values() for (_, s) in rows.keys()}
    part_name = {}
    part_prefix = {}   # sachnr -> "1113"
    if all_sachnr:
        for sachnr, tc, hg, ug in chunked_in(con,
                "SELECT teil_sachnr, teil_textcode, teil_hauptgr, teil_untergrup "
                "FROM w_teil WHERE teil_sachnr IN (%s)", all_sachnr):
            part_name[sachnr] = names.get(tc, '')
            if hg and ug:
                part_prefix[sachnr] = f"{hg}{ug}"

    # 6. main and function group names
    hg_name, fg_name = {}, {}
    for hg, fg, tc in con.execute("SELECT hgfg_hg, hgfg_fg, hgfg_textcode FROM w_hgfg"):
        fg_name[(hg, fg)] = names.get(tc, '')
        if fg in ('00', '', None):   # main-group row
            hg_name[hg] = names.get(tc, '')

    def load_grafik(gid):
        """One image as (bytes, ext), preferring the full 'Z' rendering."""
        row = con.execute(
            "SELECT grafik_format, grafik_blob FROM w_grafik WHERE grafik_grafikid=? "
            "ORDER BY (grafik_art='Z') DESC, length(grafik_blob) DESC LIMIT 1",
            (gid,)).fetchone()
        if not row:
            return None, None
        return to_png(row[1], row[0])

    # ---- assemble the tree by main group ----
    # a part's 'fit' lists the variant indices it applies to
    used_gids = {}   # grafikid -> (bytes, ext)
    failed_gids = set()  # referenced but unusable
    icons = {}
    maingroups = {}
    for btnr in sorted(diagrams):
        d = diagrams[btnr]
        hg = d['hg']
        mg = maingroups.setdefault(hg, {
            'hg': hg, 'name': hg_name.get(hg) or hg, 'icon': None, 'groups': {},
        })
        fgkey = d['fg']
        fg = mg['groups'].setdefault(fgkey, {
            'fg': fgkey, 'name': fg_name.get((hg, fgkey)) or f"{hg}/{fgkey}", 'diagrams': [],
        })
        parts = []
        for (pos, sachnr), fit in sorted(part_rows.get(btnr, {}).items()):
            p = {
                'pos': callouts.get((btnr, pos), pos),
                'sachnr': sachnr,
                'name': part_name.get(sachnr, ''),
                'fit': sorted(fit),
            }
            pre = part_prefix.get(sachnr)
            if pre:
                p['pre'] = pre
            cond = conds.get((btnr, pos))
            if cond:
                p['ln'] = [cond]
            if sachnr in sups:
                p['sup'] = sups[sachnr]
            parts.append(p)
        img_ref = None
        gid = d['grafikid']
        if gid:
            if gid not in used_gids and gid not in failed_gids:
                data, ext = load_grafik(gid)
                if data:
                    used_gids[gid] = (data, ext)
                else:
                    failed_gids.add(gid)   # ships with img:null
            if gid in used_gids:
                img_ref = f"{gid}.{used_gids[gid][1]}"
        fg['diagrams'].append({
            'btnr': btnr,
            'name': names.get(d['textcode'], '') or btnr,
            'img': img_ref,
            'parts': parts,
        })

    # main-group tile icons, one per HG used
    for hg in maingroups:
        row = con.execute(
            "SELECT hgthb_grafikid FROM w_hg_thumbnail "
            "WHERE hgthb_hg=? AND hgthb_produktart='P' LIMIT 1", (hg,)).fetchone()
        if row and row[0]:
            gid = 'icon_' + str(row[0])
            if gid not in used_gids:
                data, ext = load_grafik(row[0])
                if data:
                    used_gids[gid] = (data, ext)
            if gid in used_gids:
                maingroups[hg]['icon'] = f"{gid}.{used_gids[gid][1]}"

    mg_list = []
    for hg in sorted(maingroups):
        mg = maingroups[hg]
        mg['groups'] = sorted(mg['groups'].values(), key=lambda x: x['fg'])
        mg_list.append(mg)

    tree = {
        'chassis': chassis,
        'variants': variants,
        'maingroups': mg_list,
        'groups': [g for mg in mg_list for g in mg['groups']],
    }

    # ---- pack the .etk archive ----
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f'{chassis}.etk')
    ndiag = sum(len(g['diagrams']) for g in tree['groups'])
    nparts = sum(len(dg['parts']) for g in tree['groups'] for dg in g['diagrams'])
    # write to a temp file so an interrupted build leaves no truncated .etk
    tmp_path = out_path + '.tmp'
    try:
        with zipfile.ZipFile(tmp_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            z.writestr('tree.json', json.dumps(tree, ensure_ascii=False, separators=(',', ':')))
            for gid, (data, ext) in used_gids.items():
                # images are already compressed
                z.writestr(f'img/{gid}.{ext}', data, zipfile.ZIP_STORED)
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise
    os.replace(tmp_path, out_path)
    size = os.path.getsize(out_path)
    if not quiet:
        print(f"  {chassis}: {ndiag} diagrams, {nparts} part-lines, "
              f"{len(used_gids)} images -> {size/1e6:.1f} MB"
              + (f"  ({len(failed_gids)} diagram images missing/unconvertible)"
                 if failed_gids else ""))
    return (ndiag, nparts, size)


def chassis_btnrs(con, chassis):
    """The diagrams (btnr) the chassis's bundle carries, as build() finds them."""
    mospids = [r[0] for r in con.execute(
        "SELECT fztyp_mospid FROM w_fztyp WHERE fztyp_baureihe=?", (chassis,))]
    if not mospids:
        return set()
    btnrs = set()
    for (btnr,) in chunked_in(con,
            "SELECT DISTINCT btzeilenv_btnr FROM w_btzeilen_verbauung "
            "WHERE btzeilenv_mospid IN (%s)", mospids):
        btnrs.add(btnr)
    return btnrs


def line_quantities(con, mospids, btnrs):
    """(btnr, line pos) -> the most common quantity, when it is not 1."""
    counts = {}
    for btnr, pos, q, mospid in chunked_in(con,
            "SELECT btzeilenv_btnr, btzeilenv_pos, btzeilenv_vmenge, btzeilenv_mospid "
            "FROM w_btzeilen_verbauung WHERE btzeilenv_mospid IN (%s)", mospids):
        if btnr not in btnrs or q is None:
            continue
        d = counts.setdefault((btnr, pos), {})
        d[str(q).strip()] = d.get(str(q).strip(), 0) + 1
    out = {}
    for key, d in counts.items():
        best = max(d.items(), key=lambda kv: (kv[1], kv[0]))[0]
        if best and best != '1':
            out[key] = best
    return out


def part_supplements(con, sachnrs):
    """sachnr -> the part's name supplement ("M8X16")."""
    out = {}
    for sachnr, sup in chunked_in(con,
            "SELECT teil_sachnr, teil_benennzus FROM w_teil "
            "WHERE teil_sachnr IN (%s) AND teil_benennzus IS NOT NULL", sachnrs):
        s = str(sup or '').strip()
        if s:
            out[sachnr] = s
    return out


def part_info(con, names, sachnrs):
    """sachnr -> the Part information window's fields; empty keys are left out.

        w  weight, kg                    c  the description comment ("black")
        h  1 when hazardous goods        dn the DIN/norm number
        e  discontinued, YYYYMM          x  the exchange (remanufactured) part
        rep [[sachnr, name], ...]        superseded by
        for [[sachnr, name], ...]        replaces
        kit [[sachnr, name, qty, orderable], ...]   the parts of a set
        reach [[CAS number, substance, %, subcomponent], ...]
    """
    def name_of(sachnr):
        tc = textcodes.get(sachnr)
        return (names.get(tc) or '').strip() if tc else ''

    out = {}
    textcodes = {}
    sachnrs = {s for s in sachnrs if s}
    for sachnr, tc, kom, gew, gefahr, norm, entfall_kez, entfall_dat, tausch in chunked_in(
            con,
            "SELECT teil_sachnr, teil_textcode, teil_textcode_kom, teil_teile_gew, "
            "teil_gefahr_kl, teil_normnummer, teil_entfall_kez, teil_entfall_dat, "
            "teil_tausch FROM w_teil WHERE teil_sachnr IN (%s)", sachnrs):
        textcodes[sachnr] = tc
        rec = {}
        if gew and gew > 0:
            rec['w'] = round(float(gew), 3)
        comment = (names.get(kom) or '').strip() if kom else ''
        if comment:
            rec['c'] = comment
        if (gefahr or '').strip() == 'J':
            rec['h'] = 1
        if (norm or '').strip():
            rec['dn'] = norm.strip()
        if (entfall_kez or '').strip() == 'E' and entfall_dat:
            rec['e'] = int(entfall_dat) // 100
        if (tausch or '').strip():
            rec['x'] = tausch.strip()
        if rec:
            out[sachnr] = rec
    # name the related parts in one pass
    related = {}
    rows = {}
    for old, new in chunked_in(con,
            "SELECT teilatb_sachnr_alt, teilatb_sachnr_neu FROM w_teil_atb "
            "WHERE teilatb_sachnr_alt IN (%s)", sachnrs):
        rows.setdefault(old, {}).setdefault('rep', []).append(new)
        related[new] = None
    for old, new in chunked_in(con,
            "SELECT teilatb_sachnr_alt, teilatb_sachnr_neu FROM w_teil_atb "
            "WHERE teilatb_sachnr_neu IN (%s)", sachnrs):
        rows.setdefault(new, {}).setdefault('for', []).append(old)
        related[old] = None
    for satz, pos, part, qty, orderable in chunked_in(con,
            "SELECT ke_sachnr_satz, ke_pos, ke_sachnr_einzelteil, ke_menge, "
            "ke_beziehbar FROM w_kompl_einzelteil WHERE ke_sachnr_satz IN (%s)", sachnrs):
        rows.setdefault(satz, {}).setdefault('kit', []).append(
            (pos or 0, part, str(qty or '').strip(), orderable))
        related[part] = None
    for sachnr, cas, subst, pct, sub in chunked_in(con,
            "SELECT teilreach_sachnr, teilreach_casnr, teilreach_casname, "
            "teilreach_gewanteil, teilreach_subcomponent FROM w_teil_reach "
            "WHERE teilreach_sachnr IN (%s)", sachnrs):
        rows.setdefault(sachnr, {}).setdefault('reach', []).append(
            [(cas or '').strip(), (subst or '').strip(),
             float(pct) if pct is not None else None, (sub or '').strip()])
    missing = {s for s in related if s not in textcodes}
    for sachnr, tc in chunked_in(con,
            "SELECT teil_sachnr, teil_textcode FROM w_teil "
            "WHERE teil_sachnr IN (%s)", missing):
        textcodes[sachnr] = tc
    for sachnr, r in rows.items():
        rec = out.setdefault(sachnr, {})
        for key in ('rep', 'for'):
            if r.get(key):
                rec[key] = [[s, name_of(s)] for s in sorted(set(r[key]))]
        if r.get('kit'):
            rec['kit'] = [[s, name_of(s), q, 1 if o == 'J' else 0]
                          for _, s, q, o in sorted(r['kit'])]
        if r.get('reach'):
            rec['reach'] = sorted(r['reach'], key=lambda x: (x[3], x[1]))
    return out


def build_lines(con, chassis, names, out_dir, quiet=False):
    """Write <chassis>.lines.json.gz: each parts line's validity, keyed by callout and part.

        {"v": 3, "ln": {"<btnr>": {"<callout>|<sachnr>": [{f,t,s,a,k,c,n,q}, ...]}},
         "sup": {"<sachnr>": "M8X16"}, "pt": {"<sachnr>": {...}}}

    Returns (diagrams, lines, bytes) or None when nothing has a condition.
    """
    import gzip
    btnrs = chassis_btnrs(con, chassis)
    if not btnrs:
        return None
    conds = line_conditions(con, btnrs, names)
    mospids = [r[0] for r in con.execute(
        "SELECT fztyp_mospid FROM w_fztyp WHERE fztyp_baureihe=?", (chassis,))]
    qty = line_quantities(con, mospids, btnrs)
    # a line with only a quantity gets a record too
    for key, q in qty.items():
        conds.setdefault(key, {})['q'] = q
    if not conds:
        return None
    callouts = {}
    sachnr_of = {}
    for btnr, pos, callout, sachnr in chunked_in(con,
            "SELECT btzeilen_btnr, btzeilen_pos, btzeilen_bildposnr, btzeilen_sachnr "
            "FROM w_btzeilen WHERE btzeilen_btnr IN (%s)", sorted(btnrs)):
        callouts[(btnr, pos)] = callout if callout is not None else pos
        sachnr_of[(btnr, pos)] = sachnr
    ln = {}
    for (btnr, pos), rec in sorted(conds.items()):
        key = f"{callouts.get((btnr, pos), pos)}|{sachnr_of.get((btnr, pos), '')}"
        recs = ln.setdefault(btnr, {}).setdefault(key, [])
        # keep one copy of a repeated record
        if rec not in recs:
            recs.append(rec)
    sachnrs = {s for s in sachnr_of.values() if s}
    sup = part_supplements(con, sachnrs)
    pt = part_info(con, names, sachnrs)
    payload = json.dumps({'v': 3, 'ln': ln, 'sup': sup, 'pt': pt},
                         ensure_ascii=False,
                         separators=(',', ':')).encode('utf-8')
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f'{chassis}.lines.json.gz')
    tmp_path = path + '.tmp'
    try:
        with open(tmp_path, 'wb') as f:
            with gzip.GzipFile(fileobj=f, mode='wb', mtime=0) as g:
                g.write(payload)
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise
    os.replace(tmp_path, path)
    size = os.path.getsize(path)
    nlines = sum(len(v) for d in ln.values() for v in d.values())
    if not quiet:
        print(f"  {chassis}: {len(ln)} diagrams, {nlines} conditioned lines, "
              f"{len(pt)} parts with information -> {size/1e3:.1f} KB")
    return (len(ln), nlines, size)


def build_rules(con, chassis, names, out_dir, quiet=False, only_btnr=None):
    """Write <chassis>.rules.json.gz: the line filter data for the chassis's diagrams.

        {"v": 1, "chassis": "E46",
         "el": {"<elemid>": [kind, code, name, group, saz, valid_from, valid_to]},
         "dg": {"<btnr>": {
             "ln": [[sachnr, callout, key, group, block, from, to, side, gear, pg, extras?], ...],
             "rules": [{"k": "D", "vz": "+", "t": "TEXT", "fit": [variant idx...]|null,
                        "og": [[ogid, vart, fzeile, [[vz, elemid], ...]], ...]}, ...],
             "ueber": {"B": ["D"]}, "bed": "C", "cp": [["FROM", 20060901], ...]}}}

    ln[i] matches diagram.parts[i] in the bundle. el kinds: S option, A paint
    or upholstery, T text. A null fit means the whole diagram.

    Returns (diagrams, rules, bytes) or None when the chassis has no lines.
    """
    import gzip
    variants = []          # type keys, in the bundle's variant order
    mospid_vidx = {}
    for mospid, key in con.execute(
            "SELECT fztyp_mospid, fztyp_typschl FROM w_fztyp WHERE fztyp_baureihe=?",
            (chassis,)):
        mospid_vidx.setdefault(mospid, []).append(len(variants))
        variants.append(key)
    mospids = list(mospid_vidx)
    if not mospids:
        return None
    every = list(range(len(variants)))

    # 1. lines with per-variant fitment marks
    lines = {}   # btnr -> {(pos, sachnr): {'alt': set, 'age': {vidx: [art, months]}}}
    for btnr, pos, sachnr, mospid, alt, art, alter in chunked_in(con,
            "SELECT btzeilenv_btnr, btzeilenv_pos, btzeilenv_sachnr, btzeilenv_mospid, "
            "btzeilenv_alter_kz, btzeilenv_bed_art, btzeilenv_bed_alter "
            "FROM w_btzeilen_verbauung WHERE btzeilenv_mospid IN (%s)", mospids):
        if only_btnr and btnr != only_btnr:
            continue
        rec = lines.setdefault(btnr, {}).setdefault((pos, sachnr), {})
        if alt:
            rec.setdefault('alt', set()).update(mospid_vidx[mospid])
        if art and alter:
            for vi in mospid_vidx[mospid]:
                rec.setdefault('age', {})[vi] = [art, int(alter)]
    btnrs = sorted(lines)
    if not btnrs:
        return None

    # 2. the line's own columns
    attrs = {}
    for row in chunked_in(con,
            "SELECT btzeilen_btnr, btzeilen_pos, btzeilen_bildposnr, btzeilen_automatik, "
            "btzeilen_lenkg, btzeilen_eins, btzeilen_auslf, btzeilen_bedkez, btzeilen_regelnr, "
            "btzeilen_gruppeid, btzeilen_blocknr, btzeilen_bedkez_pg "
            "FROM w_btzeilen WHERE btzeilen_btnr IN (%s)", btnrs):
        attrs[(row[0], row[1])] = row[2:]

    # 3. which rules apply to which variants, plus the diagram-level rule
    rule_fit = {}   # (btnr, kez) -> set(vidx) | None for every variant
    for btnr, mospid, kez in chunked_in(con,
            "SELECT btebk_btnr, btebk_mospid, btebk_kez FROM w_bte_bedkurz "
            "WHERE btebk_mospid IN (%s)", mospids):
        if btnr in lines:
            s = rule_fit.setdefault((btnr, kez), set())
            if s is not None:
                s.update(mospid_vidx[mospid])
    bed_of = {}
    for btnr, kez in chunked_in(con,
            "SELECT bildtaf_btnr, bildtaf_bedkez FROM w_bildtaf WHERE bildtaf_btnr IN (%s)", btnrs):
        if kez:
            bed_of[btnr] = kez
            rule_fit[(btnr, kez)] = None
    gesamt = {}
    for btnr, kez, vz, term in chunked_in(con,
            "SELECT btebg_btnr, btebg_kez, btebg_vz, btebg_gesamtterm FROM w_bte_bedgesamt "
            "WHERE btebg_btnr IN (%s)", btnrs):
        if (btnr, kez) in rule_fit:
            gesamt[(btnr, kez)] = (vz or '+', term or '')
    ogs = {}
    for btnr, kez, ogid, vart, fz in chunked_in(con,
            "SELECT btebo_btnr, btebo_kez, btebo_ogid, btebo_vart, btebo_fzeile FROM w_bte_bedog "
            "WHERE btebo_btnr IN (%s)", btnrs):
        if (btnr, kez) in gesamt:
            ogs.setdefault((btnr, kez), {})[ogid] = [vart or '', fz or '']
    elems = {}
    for btnr, kez, ogid, pos, vz, elemid in chunked_in(con,
            "SELECT btebe_btnr, btebe_kez, btebe_ogid, btebe_pos, btebe_vz, btebe_elemid "
            "FROM w_bte_bedelem WHERE btebe_btnr IN (%s)", btnrs):
        if (btnr, kez) in gesamt:
            elems.setdefault((btnr, kez, ogid), []).append((pos or 0, vz or '+', elemid))
    ueber = {}
    for btnr, kez, kezu in chunked_in(con,
            "SELECT DISTINCT btebu_btnr, btebu_kez, btebu_kezueber FROM w_bte_bedueber "
            "WHERE btebu_btnr IN (%s)", btnrs):
        ueber.setdefault(btnr, {}).setdefault(kez, []).append(kezu)
    bte_cp = {}
    for btnr, art, datum in chunked_in(con,
            "SELECT bildtafc_btnr, bildtafc_art, bildtafc_datum FROM w_bildtaf_cp "
            "WHERE bildtafc_btnr IN (%s)", btnrs):
        bte_cp.setdefault(btnr, []).append([art, datum])
    line_cp = {}
    for mospid, btnr, pos, typ, werk, art, datum, vin, vinprod, vmin, vmax, alter in chunked_in(con,
            "SELECT btzeilenc_mospid, btzeilenc_btnr, btzeilenc_pos, btzeilenc_typschl, "
            "btzeilenc_werk, btzeilenc_art, btzeilenc_datum, btzeilenc_vin, btzeilenc_vin_proddatum, "
            "btzeilenc_vin_min, btzeilenc_vin_max, btzeilenc_alter FROM w_btzeilen_cp "
            "WHERE btzeilenc_mospid IN (%s)", mospids):
        if btnr in lines:
            line_cp.setdefault((btnr, pos), []).append(
                [sorted(mospid_vidx[mospid]), typ, werk, art, datum, vin, vinprod, vmin, vmax, alter])

    # 4. the elements the rules mention
    elemids = {e for rows in elems.values() for (_, _, e) in rows}
    el = {}
    for elemid, tc, egid, ogid, excl, art, pnr, hz, saz, gv, gb, afl in chunked_in(con,
            "SELECT b.bed_elemid, b.bed_textcode, b.bed_egid, b.bed_ogid, e.eg_exklusiv, "
            "s.bedsala_art, s.bedsala_pnr, s.bedsala_hz, s.bedsala_saz, s.bedsala_gilt_v, "
            "s.bedsala_gilt_b, a.bedafl_code FROM w_bed b LEFT JOIN w_eg e ON e.eg_id=b.bed_egid "
            "LEFT JOIN w_bed_sala s ON s.bedsala_id=b.bed_elemid "
            "LEFT JOIN w_bed_afl a ON a.bedafl_id=b.bed_elemid WHERE b.bed_elemid IN (%s)", elemids):
        if str(elemid) in el:
            continue
        if ogid == 'AFL':
            kind, code = 'A', afl or ''
        elif ogid == 'TEXT':
            kind, code = 'T', ''
        else:
            kind, code = 'S', (art or '') + (pnr or '') + (hz or '')
        el[str(elemid)] = [kind, code, (names.get(tc) or '').strip(),
                           str(egid) if (excl or '').upper() == 'J' else None,
                           1 if (saz or '').upper() == 'J' else 0, gv, gb]

    # 5. assemble, per diagram, in the bundle's order
    dg = {}
    nrules = 0
    for btnr in btnrs:
        rows = []
        for (pos, sachnr), rec in sorted(lines[btnr].items()):
            a = attrs.get((btnr, pos)) or (None,) * 10
            callout, auto, lenkg, eins, auslf, bedkez, regelnr, gruppe, block, pg = a
            key = (str(bedkez) + ('' if regelnr is None else str(regelnr))) if bedkez else None
            row = [(sachnr or '').strip(), pos if callout is None else callout, key, gruppe or 0, block or 0,
                   int(eins) // 100 if eins else 0, int(auslf) // 100 if auslf else 0,
                   lenkg if lenkg in ('L', 'R') else '', auto if auto in ('A', 'M') else '',
                   pg or '']
            extras = {}
            if rec.get('alt'):
                extras['alt'] = sorted(rec['alt'])
            if rec.get('age'):
                extras['age'] = {str(k): v for k, v in sorted(rec['age'].items())}
            if (btnr, pos) in line_cp:
                extras['cp'] = line_cp[(btnr, pos)]
            if extras:
                row.append(extras)
            rows.append(row)
        entry = {'ln': rows}
        rules = []
        for (b, kez), fit in sorted(rule_fit.items(), key=lambda kv: (kv[0][0], len(kv[0][1]), kv[0][1])):
            if b != btnr or (b, kez) not in gesamt:
                continue
            vz, term = gesamt[(b, kez)]
            og_list = []
            for ogid, (vart, fz) in sorted(ogs.get((b, kez), {}).items()):
                members = [[evz, eid] for (_, evz, eid) in sorted(elems.get((b, kez, ogid), []))]
                og_list.append([ogid, vart, fz, members])
            rules.append({'k': kez, 'vz': vz, 't': term,
                          'fit': None if fit is None or len(fit) == len(every) else sorted(fit),
                          'og': og_list})
        if rules:
            entry['rules'] = rules
            nrules += len(rules)
        if btnr in ueber:
            entry['ueber'] = ueber[btnr]
        if btnr in bed_of:
            entry['bed'] = bed_of[btnr]
        if btnr in bte_cp:
            entry['cp'] = bte_cp[btnr]
        dg[btnr] = entry
    payload = json.dumps({'v': 1, 'chassis': chassis, 'el': el, 'dg': dg},
                         ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f'{chassis}.rules.json.gz')
    tmp_path = path + '.tmp'
    try:
        with open(tmp_path, 'wb') as f:
            with gzip.GzipFile(fileobj=f, mode='wb', mtime=0) as g:
                g.write(payload)
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise
    os.replace(tmp_path, path)
    size = os.path.getsize(path)
    if not quiet:
        print(f"  {chassis}: {len(dg)} diagrams, {nrules} rules, {len(el)} elements "
              f"-> {size/1e3:.1f} KB")
    return (len(dg), nrules, size)


def build_hotspots(con, chassis, out_dir, quiet=False):
    """Write <chassis>.hs.json.gz: the clickable callout rectangles per diagram.

        {"v": 1, "bt": {"<btnr>": [["<pos>", x1, y1, x2, y2], ...], ...}}

    Coordinates are pixels of the shipped 'Z' image. Returns (diagrams,
    rectangles, bytes) or None.
    """
    import gzip
    btnrs = chassis_btnrs(con, chassis)
    if not btnrs:
        return None

    # diagrams can share a graphic, so fetch per distinct graphic
    bt_gid = {}
    for btnr, gid in chunked_in(con,
            "SELECT bildtaf_btnr, bildtaf_grafikid FROM w_bildtaf "
            "WHERE bildtaf_btnr IN (%s)", sorted(btnrs)):
        if gid:
            bt_gid[btnr] = gid
    if not bt_gid:
        return None

    # 'Z' rows only; other renderings use other coordinates
    gid_rects = {}
    for gid, pos, x1, y1, x2, y2 in chunked_in(con,
            "SELECT grafikhs_grafikid, grafikhs_bildposnr, grafikhs_topleft_x, "
            "       grafikhs_topleft_y, grafikhs_bottomright_x, grafikhs_bottomright_y "
            "FROM w_grafik_hs WHERE grafikhs_art='Z' AND grafikhs_grafikid IN (%s)",
            sorted(set(bt_gid.values()))):
        if pos is None or None in (x1, y1, x2, y2):
            continue
        x1, y1, x2, y2 = int(x1), int(y1), int(x2), int(y2)
        # normalise the corner order and drop zero-area rectangles
        lo_x, hi_x = min(x1, x2), max(x1, x2)
        lo_y, hi_y = min(y1, y2), max(y1, y2)
        if hi_x <= lo_x or hi_y <= lo_y:
            continue
        gid_rects.setdefault(gid, []).append(
            [str(pos), lo_x, lo_y, hi_x, hi_y])

    bt = {}
    nrect = 0
    for btnr in sorted(bt_gid):
        rects = gid_rects.get(bt_gid[btnr])
        if not rects:
            continue
        bt[btnr] = rects
        nrect += len(rects)
    if not bt:
        return None

    payload = json.dumps({'v': 1, 'bt': bt},
                         ensure_ascii=False,
                         separators=(',', ':')).encode('utf-8')
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f'{chassis}.hs.json.gz')
    tmp_path = path + '.tmp'
    try:
        with open(tmp_path, 'wb') as f:
            f.write(gzip.compress(payload, 9))
    except BaseException:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise
    os.replace(tmp_path, path)
    size = os.path.getsize(path)
    if not quiet:
        print(f"  {chassis}: {len(bt)} diagrams with callouts, {nrect} rectangles "
              f"-> {size/1e3:.1f} KB")
    return (len(bt), nrect, size)


def build_vin_index(con, out_dir):
    """Write vin-index.json.gz: production-number ranges (last 7 VIN chars) -> vehicle.

    Ranges are sorted by start for binary search.
    """
    import gzip
    rows = con.execute(
        "SELECT f.fgstnr_von, f.fgstnr_bis, t.fztyp_baureihe, f.fgstnr_mospid, "
        "       f.fgstnr_prod, t.fztyp_erwvbez, t.fztyp_karosserie, "
        "       t.fztyp_motor, t.fztyp_lenkung "
        "FROM w_fgstnr f "
        "JOIN w_fztyp t ON t.fztyp_typschl=f.fgstnr_typschl "
        "              AND t.fztyp_mospid=f.fgstnr_mospid "
        "ORDER BY f.fgstnr_von").fetchall()
    variants = {}          # (chassis,mospid,model,body,motor,steer) -> index
    def vidx(r):
        """Index of this row's variant, added on first sight."""
        key = (r[2], r[3], r[5] or '', r[6] or '', r[7] or '', r[8] or '')
        if key not in variants:
            variants[key] = len(variants)
        return variants[key]
    ranges = [[r[0], r[1], vidx(r), r[4]] for r in rows]   # [von,bis,vidx,proddate]
    vlist = [list(k) for k, _ in sorted(variants.items(), key=lambda kv: kv[1])]
    payload = json.dumps({'variants': vlist, 'ranges': ranges},
                         separators=(',', ':')).encode()
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, 'vin-index.json.gz')
    with open(path, 'wb') as f:
        f.write(gzip.compress(payload, 6))
    print(f"wrote {path} ({len(ranges):,} ranges, {len(vlist)} variants, "
          f"{os.path.getsize(path)/1e6:.1f} MB)")


def build_vehicle_index(con, out_dir):
    """Write vehicles.json: chassis -> body -> model -> [[steer, gear, year, mospid], ...]."""
    rows = con.execute(
        "SELECT fztyp_baureihe, fztyp_karosserie, fztyp_erwvbez, fztyp_lenkung, "
        "       fztyp_getriebe, fztyp_einsatz, fztyp_mospid "
        "FROM w_fztyp "
        "ORDER BY fztyp_baureihe, fztyp_karosserie, fztyp_erwvbez").fetchall()
    tree = {}
    for ch, body, model, steer, gear, year, mospid in rows:
        (tree.setdefault(ch, {}).setdefault(body or '', {})
             .setdefault(model or '', []).append([steer or '', gear or '', year or '', mospid]))
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, 'vehicles.json')
    with open(path, 'w') as f:
        json.dump(tree, f, separators=(',', ':'))
    print(f"wrote {path} ({len(tree)} chassis, {len(rows)} variants, "
          f"{os.path.getsize(path)/1e6:.2f} MB)")


def build_vehicle_thumbs(con, out_dir):
    """Write thumbs/<chassis>_<body>.jpg car photos plus a thumbs.json index."""
    tdir = os.path.join(out_dir, 'thumbs')
    os.makedirs(tdir, exist_ok=True)
    rows = con.execute(
        "SELECT t.baureihekar_baureihe, t.baureihekar_karosserie, "
        "       g.grafik_format, g.grafik_laenge, g.grafik_blob "
        "FROM w_baureihe_kar_thb t "
        "JOIN w_grafik g ON g.grafik_grafikid = t.baureihekar_grafikid").fetchall()
    index = {}
    total = 0
    for ch, body, fmt, laenge, blob in rows:
        if not blob:
            continue
        data = bytes(blob)
        if laenge and laenge < len(data):     # blobs are stored 4 KB-padded
            data = data[:laenge]
        # normalise everything to a JPEG of at most 400px
        if HAVE_PIL:
            try:
                img = Image.open(io.BytesIO(data))
                if img.width > 400:
                    img = img.resize((400, round(img.height * 400 / img.width)),
                                     Image.LANCZOS)
                if img.mode in ('RGBA', 'P', 'LA'):
                    bg = Image.new('RGB', img.size, (255, 255, 255))
                    bg.paste(img.convert('RGBA'), mask=img.convert('RGBA').split()[-1])
                    img = bg
                elif img.mode != 'RGB':
                    img = img.convert('RGB')
                buf = io.BytesIO()
                img.save(buf, 'JPEG', quality=82)
                data = buf.getvalue()
            except Exception as e:              # keep the original bytes
                print(f"  note: could not re-encode thumb {ch}_{body}: {e}",
                      file=sys.stderr)
        # strip path separators so a DB value cannot write outside thumbs/
        safe = ''.join(c for c in f"{ch}_{body}" if c not in '/\\')
        name = f"{safe}.jpg"
        with open(os.path.join(tdir, name), 'wb') as f:
            f.write(data)
        index[f"{ch}_{body}"] = name
        total += len(data)
    with open(os.path.join(tdir, 'thumbs.json'), 'w') as f:
        json.dump(index, f, separators=(',', ':'))
    print(f"wrote {tdir}/ ({len(index)} car photos, {total/1e3:.0f} KB) + thumbs.json")


def main():
    """CLI entry: pack the catalogue per chassis, or one side file on request."""
    ap = argparse.ArgumentParser(description="Pack ETK into per-chassis .etk bundles")
    ap.add_argument('--db', required=True, help='etk.sqlite (the dumped catalogue)')
    ap.add_argument('--chassis', help='one chassis id (default: all)')
    ap.add_argument('--out', default='data/etk', help='output dir for .etk archives')
    ap.add_argument('--iso', default='en', help='language for names (default en)')
    ap.add_argument('--vin-index', action='store_true',
                    help='also write vin-index.json.gz (the VIN decoder data)')
    ap.add_argument('--vin-index-only', action='store_true',
                    help='write only vin-index.json.gz and exit')
    ap.add_argument('--vehicles-only', action='store_true',
                    help='write only vehicles.json (the attribute drill-down) and exit')
    ap.add_argument('--thumbs-only', action='store_true',
                    help='write only thumbs/ (the car photos) and exit')
    ap.add_argument('--hotspots', action='store_true',
                    help='write only <chassis>.hs.json.gz (the diagram callout '
                         'rectangles) and exit; a full run always writes them')
    ap.add_argument('--lines', action='store_true',
                    help='write only <chassis>.lines.json.gz (each parts line\'s '
                         'validity: dates, steering, gearbox, condition, note) '
                         'and exit; a bundle built by a full run carries them inline')
    ap.add_argument('--rules', action='store_true',
                    help='write only <chassis>.rules.json.gz (the catalogue\'s own line '
                         'filter: equipment rules, line keys, changepoints) and exit')
    ap.add_argument('--only-btnr', help='with --rules: one diagram only (fixtures)')
    args = ap.parse_args()

    if not os.path.exists(args.db):
        print(f"no {args.db}", file=sys.stderr); sys.exit(1)

    con = sqlite3.connect(args.db)

    if args.vin_index_only:
        build_vin_index(con, args.out)
        return
    if args.vehicles_only:
        build_vehicle_index(con, args.out)
        return

    # side files read no image blobs, so they run before the w_grafik index
    if args.lines:
        targets = [args.chassis] if args.chassis else chassis_list(con)
        names = resolve_names(con, args.iso)
        print(f"writing line validity for {len(targets)} chassis...")
        nch = ndiag = nln = nbytes = 0
        for ch in targets:
            r = build_lines(con, ch, names, args.out, quiet=False)
            if r:
                nch += 1
                ndiag += r[0]
                nln += r[1]
                nbytes += r[2]
        print(f"done: {nch}/{len(targets)} chassis, {ndiag:,} diagrams, "
              f"{nln:,} conditioned lines, {nbytes/1e6:.2f} MB total")
        return

    if args.rules:
        targets = [args.chassis] if args.chassis else chassis_list(con)
        names = resolve_names(con, args.iso)
        print(f"writing line filter rules for {len(targets)} chassis...")
        nch = ndiag = nrul = nbytes = 0
        for ch in targets:
            r = build_rules(con, ch, names, args.out, quiet=False, only_btnr=args.only_btnr)
            if r:
                nch += 1
                ndiag += r[0]
                nrul += r[1]
                nbytes += r[2]
        print(f"done: {nch}/{len(targets)} chassis, {ndiag:,} diagrams, "
              f"{nrul:,} rules, {nbytes/1e6:.2f} MB total")
        return

    if args.hotspots:
        targets = [args.chassis] if args.chassis else chassis_list(con)
        print(f"writing callout hotspots for {len(targets)} chassis...")
        nch = ndiag = nrect = nbytes = 0
        for ch in targets:
            r = build_hotspots(con, ch, args.out, quiet=False)
            if r:
                nch += 1
                ndiag += r[0]
                nrect += r[1]
                nbytes += r[2]
        print(f"done: {nch}/{len(targets)} chassis, {ndiag:,} diagrams with "
              f"callouts, {nrect:,} rectangles, {nbytes/1e6:.2f} MB total")
        return

    # image lookups below need this index to be fast
    try:
        con.execute("CREATE INDEX IF NOT EXISTS idx_grafik_grafikid "
                    "ON w_grafik(grafik_grafikid)")
        con.commit()
    except Exception as e:
        print(f"warning: could not create idx_grafik_grafikid on "
              f"w_grafik(grafik_grafikid) ({e}) -- image lookups will be "
              f"slow (read-only database?)", file=sys.stderr)

    if args.thumbs_only:
        build_vehicle_thumbs(con, args.out)
        return

    if not HAVE_PIL:
        print("note: Pillow not installed -- TIF diagrams will be skipped "
              "(pip install Pillow to include them)", file=sys.stderr)
    print("resolving names...")
    names = resolve_names(con, args.iso)
    print(f"  {len(names)} names ({args.iso})")

    targets = [args.chassis] if args.chassis else chassis_list(con)
    print(f"building {len(targets)} chassis...")
    built = []
    for ch in targets:
        r = build(con, ch, names, args.out, quiet=False)
        if r:
            built.append(ch)
            build_hotspots(con, ch, args.out, quiet=False)
    print(f"done: {len(built)}/{len(targets)} chassis packed into {args.out}/")

    # a single-chassis run merges into the existing index.json
    idx_path = os.path.join(args.out, 'index.json')
    have = set(built)
    if args.chassis and os.path.exists(idx_path):
        try:
            have |= set(json.load(open(idx_path)))
        except Exception as e:
            print(f"warning: could not merge existing {idx_path}: {e}",
                  file=sys.stderr)
    with open(idx_path, 'w') as f:
        json.dump(sorted(have), f)
    print(f"wrote {idx_path} ({len(have)} chassis)")

    if args.vin_index:
        build_vin_index(con, args.out)
    build_vehicle_index(con, args.out)


if __name__ == '__main__':
    main()
