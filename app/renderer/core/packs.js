/**
 * @file Reads packs: many files stored together in one zstd frame, as an
 * offline build carries its data. An index beside a pack gives each member's
 * offset, length and CRC-32. Published as the `bmwebPacks` global.
 *
 * - scripts/build/pack_offline.py makes the packs; the hosted site has none.
 * - A member that fails its CRC-32 throws; wrong bytes are never returned.
 */

(function (root) {
  'use strict';

  /** The CRC-32 table, made on first use. @type {Uint32Array|null} */
  let table = null;
  /**
   * CRC-32 (the zlib one) of some bytes.
   * @param {Uint8Array} bytes - What to sum.
   * @returns {number} Unsigned.
   */
  function crc32(bytes) {
    if (!table) {
      table = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
          c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++)
      c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /**
   * A reader over one folder of packs. A pack is unpacked whole to read one
   * member, so the last few are kept.
   * @param {object} o - How to read.
   * @param {(name: string) => Promise<Uint8Array>} o.fetchPack - A pack's
   *   bytes, by its file name.
   * @param {(z: Uint8Array) => Uint8Array} o.decompress - zstd.
   * @param {number} [o.keep=2] - How many unpacked packs to hold (32 MB each).
   * @returns {{member: (name: string, rawLength: number, at: number[]) =>
   *   Promise<Uint8Array>}}
   */
  function reader(o) {
    const keep = o.keep || 2;
    /** @type {Map<string, Promise<Uint8Array>>} newest last */
    const held = new Map();

    const unpacked = (name, rawLength) => {
      const hit = held.get(name);
      if (hit) {
        held.delete(name);
        held.set(name, hit);
        return hit;
      }
      const p = o.fetchPack(name).then((z) => {
        const raw = o.decompress(z);
        if (raw.length !== rawLength)
          throw new Error(
            `pack ${name} unpacked to ${raw.length} bytes, not its ${rawLength}`
          );
        return raw;
      });
      held.set(name, p);
      p.catch(() => {
        if (held.get(name) === p) held.delete(name);
      });
      while (held.size > keep) held.delete(held.keys().next().value);
      return p;
    };

    /**
     * One member, as a copy of its own bytes.
     * @param {string} name - The pack's file name.
     * @param {number} rawLength - The pack's unpacked length, from the index.
     * @param {number[]} at - [offset, length, crc32] within the pack.
     * @returns {Promise<Uint8Array>}
     * @throws {Error} When the pack cannot be read, or the member is not
     *   the bytes that were packed.
     */
    const member = async (name, rawLength, at) => {
      const raw = await unpacked(name, rawLength);
      const [offset, length, crc] = at;
      if (offset + length > raw.length)
        throw new Error(`pack ${name} is shorter than its index says`);
      const bytes = raw.slice(offset, offset + length);
      if (crc32(bytes) !== crc)
        throw new Error(
          `a file from pack ${name} is not what was packed; it was not used`
        );
      return bytes;
    };
    return { member };
  }

  /**
   * Whether this build may carry packs: an offline build, or a development copy
   * that sets BMWEB_PACKS.
   * @returns {boolean}
   */
  function wanted() {
    return !!(root.BMWEB_OFFLINE || root.BMWEB_PACKS);
  }

  /**
   * A folder of packed archives (a car's ISTA bundle, its wiring archive).
   *
   *   <dir>/index.json    {"packs", "raw", "archives": {"E46.ista":
   *                        [list file, its length, its crc32]}}
   *   <dir>/E46.idx.zst   {"<member>": [pack, offset, length, crc32, gz?]}
   *
   * `gz` marks a member stored unzipped that was gzipped in the archive.
   * @param {object} o - How to read.
   * @param {string} o.dir - The folder's URL, no trailing slash.
   * @param {(url: string) => Promise<Response>} o.fetch - A fetch that
   *   reaches the files.
   * @param {(z: Uint8Array) => Uint8Array} o.decompress - zstd.
   * @param {number} [o.keep] - Unpacked packs to hold (see reader).
   * @returns {{has: (archive: string) => Promise<boolean>,
   *   members: (archive: string) => Promise<string[]|undefined>,
   *   file: (archive: string, member: string) =>
   *     Promise<{bytes: Uint8Array, gz: boolean}|null|undefined>}}
   *   `file` and `members` answer undefined for an archive this build does not
   *   pack, and `file` null for a member the archive does not have.
   */
  function archives(o) {
    /** @type {Promise<{index: any, read: {member: Function}}|null>|null} */
    let opening = null;
    /** @type {Map<string, Promise<Record<string, number[]>>>} */
    const lists = new Map();
    const bytesOf = async (name) => {
      const r = await o.fetch(`${o.dir}/${name}`);
      if (!r.ok)
        throw new Error(`${o.dir}/${name}: ${r.statusText || r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    const open = () => {
      if (!opening)
        opening = (async () => {
          if (!wanted()) return null;
          try {
            const r = await o.fetch(`${o.dir}/index.json`);
            if (!r.ok) return null;
            const index = await r.json();
            if (!index || !index.archives || !Array.isArray(index.packs))
              return null;
            return {
              index,
              read: reader({
                fetchPack: bytesOf,
                decompress: o.decompress,
                keep: o.keep,
              }),
            };
          } catch (e) {
            // The index could not be read: ask again next time.
            opening = null;
            return null;
          }
        })();
      return opening;
    };
    const list = (st, archive) => {
      if (!lists.has(archive)) {
        const [file, length, crc] = st.index.archives[archive];
        const p = bytesOf(file).then((z) => {
          const raw = o.decompress(z);
          if (raw.length !== length || crc32(raw) !== crc)
            throw new Error(`the list of ${archive} is not what was packed`);
          return JSON.parse(new TextDecoder('utf-8').decode(raw));
        });
        lists.set(archive, p);
        p.catch(() => lists.delete(archive));
      }
      return lists.get(archive);
    };
    return {
      async has(archive) {
        const st = await open();
        return !!(st && st.index.archives[archive]);
      },
      async members(archive) {
        const st = await open();
        if (!st || !st.index.archives[archive]) return undefined;
        return Object.keys(await list(st, archive));
      },
      async file(archive, member) {
        const st = await open();
        if (!st || !st.index.archives[archive]) return undefined;
        const at = (await list(st, archive))[member];
        if (!at) return null;
        const bytes = await st.read.member(
          st.index.packs[at[0]],
          st.index.raw[at[0]],
          at.slice(1, 4)
        );
        return { bytes, gz: !!at[4] };
      },
    };
  }

  /** Readers by folder URL. */
  const folders = new Map();
  /**
   * The reader over one folder of packed archives, made once so callers share
   * its unpacked packs.
   * @param {string} dir - The folder's URL, no trailing slash.
   * @param {(url: string) => Promise<Response>} fetch - A fetch that reaches
   *   the files.
   * @param {(z: Uint8Array) => Uint8Array} decompress - zstd.
   * @returns {ReturnType<typeof archives>}
   */
  function folder(dir, fetch, decompress) {
    if (!folders.has(dir))
      folders.set(dir, archives({ dir, fetch, decompress }));
    return folders.get(dir);
  }

  const api = { crc32, reader, wanted, archives, folder };
  if (typeof root !== 'undefined') root.bmwebPacks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
