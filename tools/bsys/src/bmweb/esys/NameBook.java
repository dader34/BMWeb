package bmweb.esys;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * The names known for one CAFD version, from names/&lt;id&gt;.tsv in names.jar
 * (made by tools/export/bsys_coding_names.py).
 *
 * A name is proven when it was made for this version, or is the maker's own for
 * a group with exactly this layout. The proven sources come first.
 */
final class NameBook {
    /** Ends a name not proven for the open CAFD version. */
    private static final String UNPROVEN = " (?)";
    /** Settings with this many values or fewer look alike, so a borrowed name needs more. */
    private static final int FLAG_VALUES = 2;
    /** Where the names by single setting stand among the sources. */
    private static final String SCOPED = "1", COMMUNITY = "3";
    private static final String[] SHEETS_AND_LEGACY = {"5", "6", "7"};

    /** A name, and whether it is proven for this version. */
    static final class Found {
        final String name;
        final boolean proven;

        Found(String name, boolean proven) {
            this.name = name;
            this.proven = proven;
        }

        String marked() {
            return proven ? name : name + UNPROVEN;
        }
    }

    /** A setting's name (null when none is known) and its values' names by their bytes in hex. */
    static final class Setting {
        Found name;
        final Map<String, Found> values = new HashMap<>();
    }

    /** One source's names for a group: its own, its settings' by field, their values' by field and hex. */
    private static final class Group {
        String name;
        final Map<String, String> settings = new HashMap<>();
        final Map<String, Map<String, String>> values = new HashMap<>();
        /** Names that differ by version: by field (and value), each name and its versions. */
        final Map<String, Map<String, List<String>>> settingsBy = new HashMap<>();
        final Map<String, Map<String, List<String>>> valuesBy = new HashMap<>();
        /** The names of a two-value setting's default and other value. */
        final Map<String, String[]> pairs = new HashMap<>();

        Map<String, String> valuesOf(String field) {
            return values.getOrDefault(field, Collections.emptyMap());
        }
    }

    private final String version;
    /** Each group's lines, by address, until they are first asked for. */
    private final Map<String, List<String>> unread = new HashMap<>();
    /** By tier and address. */
    private final Map<String, Group> single = new HashMap<>();
    /** By source (B or T), address and layout; a layout of * is any. */
    private final Map<String, Group> byLayout = new HashMap<>();
    /** The layouts of a source's address. */
    private final Map<String, List<Group>> layouts = new HashMap<>();

    private NameBook(String version) {
        this.version = version;
    }

    /** The names for a CAFD; none when the jar has no file for it. */
    static NameBook of(String id, String version) {
        NameBook book = new NameBook(version);
        try (InputStream in = NameBook.class.getResourceAsStream("/names/" + id + ".tsv")) {
            if (in == null) return book;
            BufferedReader lines = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
            for (String line; (line = lines.readLine()) != null; ) {
                int tab = line.indexOf('\t');
                book.unread.computeIfAbsent(line.substring(0, tab), k -> new ArrayList<>()).add(line.substring(tab + 1));
            }
        } catch (IOException e) {
            return new NameBook(version);
        }
        return book;
    }

    /** Reads a group's lines, once. */
    private void read(String address) {
        List<String> lines = unread.remove(address);
        if (lines != null) for (String line : lines) read(address, line.split("\t", -1));
    }

    private void read(String address, String[] c) {
        if (c[0].equals("B") || c[0].equals("T")) {
            readLayout(address, c);
            return;
        }
        String field = c[1] + "|" + c[2] + "|" + c[3];
        if (c[0].endsWith("D")) {
            single(c[0].substring(0, 1), address).pairs.putIfAbsent(field, new String[] {c[4], c[5]});
            return;
        }
        if (!c[6].isEmpty() && !covers(c[6])) return;
        Group group = single(c[0], address);
        if (c[1].isEmpty()) {
            if (group.name == null) group.name = c[5];
        } else if (c[4].isEmpty()) {
            group.settings.putIfAbsent(field, c[5]);
        } else {
            group.values.computeIfAbsent(field, k -> new HashMap<>()).putIfAbsent(c[4], c[5]);
        }
    }

    private Group single(String tier, String address) {
        return single.computeIfAbsent(tier + address, k -> new Group());
    }

    private void readLayout(String address, String[] c) {
        Group group = byLayout.computeIfAbsent(c[0] + address + "|" + c[2], k -> {
            Group made = new Group();
            layouts.computeIfAbsent(c[0] + address, a -> new ArrayList<>()).add(made);
            return made;
        });
        String field = c[3] + "|" + c[4] + "|" + c[5], value = c[6], name = c[7];
        switch (c[1]) {
            case "G": group.name = name; break;
            case "F": group.settings.put(field, name); break;
            case "V": group.values.computeIfAbsent(field, k -> new HashMap<>()).put(value, name); break;
            case "W": group.settingsBy.computeIfAbsent(field, k -> new TreeMap<>()).put(name, versions(c)); break;
            case "X": group.valuesBy.computeIfAbsent(field + "|" + value, k -> new TreeMap<>()).put(name, versions(c)); break;
            default: break;
        }
    }

    private static List<String> versions(String[] c) {
        return List.of(c[8].split(","));
    }

    /** Whether a list of versions and spans (052, 062-, -052, 052-061) has this version. */
    private boolean covers(String spans) {
        for (String span : spans.split(",")) {
            int dash = span.indexOf('-');
            String from = dash < 0 ? span : span.substring(0, dash), to = dash < 0 ? span : span.substring(dash + 1);
            if ((from.isEmpty() || version.compareTo(from) >= 0)
                && (to.isEmpty() || version.startsWith(to) || version.compareTo(to) <= 0)) return true;
        }
        return false;
    }

    /** A group's name. */
    Found group(String address, String layout) {
        read(address);
        Group scoped = single.get(SCOPED + address);
        if (scoped != null && scoped.name != null) return new Found(scoped.name, true);
        Group own = byLayout.get("B" + address + "|" + layout);
        if (own != null && own.name != null) return new Found(own.name, true);
        List<Group> others = new ArrayList<>();
        others.add(single.get(COMMUNITY + address));
        others.add(byLayout.get("B" + address + "|*"));
        others.add(byLayout.get("T" + address + "|" + layout));
        others.add(byLayout.get("T" + address + "|*"));
        for (String tier : SHEETS_AND_LEGACY) others.add(single.get(tier + address));
        for (Group other : others)
            if (other != null && other.name != null) return new Found(other.name, false);
        return null;
    }

    /**
     * A setting's name and its values' names.
     * @param alone whether it is its group's only setting
     * @param codes its values' bytes in hex
     * @param own its name in the data, or null
     */
    Setting setting(String address, String layout, String field, boolean alone, Set<String> codes, String defaultCode, String own) {
        read(address);
        List<Setting> sources = new ArrayList<>();
        sources.add(fromSingle(SCOPED, address, field, codes, defaultCode, true));
        sources.add(fromOwnLayout(address, layout, field, codes));
        sources.add(fromSingle(COMMUNITY, address, field, codes, defaultCode, false));
        sources.add(fromOtherTool(address, layout, field, alone, codes));
        for (String tier : SHEETS_AND_LEGACY) sources.add(fromSingle(tier, address, field, codes, defaultCode, false));
        sources.add(fromOwnField(address, field, codes));
        Setting made = new Setting();
        String name = own;
        for (Setting s : sources)
            if (name == null && s != null && s.name != null) {
                made.name = s.name;
                name = s.name.name;
            }
        // values only from sources that mean the same setting
        for (Setting s : sources)
            if (s != null && (s.name == null || s.name.name.equalsIgnoreCase(name))) s.values.forEach(made.values::putIfAbsent);
        return made;
    }

    private Setting fromSingle(String tier, String address, String field, Set<String> codes, String defaultCode, boolean proven) {
        Group group = single.get(tier + address);
        if (group == null) return null;
        Setting made = new Setting();
        String name = group.settings.get(field);
        if (name != null) made.name = new Found(name, proven);
        group.valuesOf(field).forEach((code, value) -> made.values.put(code, new Found(value, proven)));
        String[] pair = group.pairs.get(field);
        if (pair != null && codes.size() == 2 && codes.contains(defaultCode))
            for (String code : codes) made.values.putIfAbsent(code, new Found(pair[code.equals(defaultCode) ? 0 : 1], proven));
        return made;
    }

    /** The maker's own names for a group of exactly this layout. */
    private Setting fromOwnLayout(String address, String layout, String field, Set<String> codes) {
        Group group = byLayout.get("B" + address + "|" + layout);
        if (group == null) return null;
        Map<String, String> values = group.valuesOf(field);
        Setting made = new Setting();
        if (group.settings.containsKey(field)) {
            Found name = pick(group.settingsBy.get(field), group.settings.get(field));
            // a value it does not name may mean the setting was given another use
            made.name = new Found(name.name, name.proven && (values.isEmpty() || values.keySet().containsAll(codes)));
        }
        values.forEach((code, value) -> made.values.put(code, pick(group.valuesBy.get(field + "|" + code), value)));
        return made;
    }

    /** Another tool's names: for this layout, or else by field where the values leave no doubt. */
    private Setting fromOtherTool(String address, String layout, String field, boolean alone, Set<String> codes) {
        Group group = byLayout.get("T" + address + "|" + layout);
        if (group != null) {
            String name = group.settings.get(field);
            String[] at = field.split("\\|");
            boolean wide = alone && Integer.parseInt(at[1]) > Integer.parseInt(at[0]);
            if (name == null || !(wide || group.valuesOf(field).keySet().containsAll(codes))) return null;
            return unproven(name, group.valuesOf(field));
        }
        if (codes.size() <= FLAG_VALUES) return null;
        Setting made = null;
        for (Group other : layouts.getOrDefault("T" + address, List.of())) {
            String name = other.settings.get(field);
            if (name == null || !other.valuesOf(field).keySet().containsAll(codes)) continue;
            if (made == null) made = unproven(name, other.valuesOf(field));
            else if (!made.name.name.equalsIgnoreCase(name)) return null;
        }
        return made;
    }

    /** The maker's own name for the same field in other layouts, when they all agree. */
    private Setting fromOwnField(String address, String field, Set<String> codes) {
        String name = null;
        Map<String, String> values = new HashMap<>();
        for (Group other : layouts.getOrDefault("B" + address, List.of())) {
            String found = other.settings.get(field);
            if (found == null || !codes.containsAll(other.valuesOf(field).keySet())) continue;
            Map<String, List<String>> by = other.settingsBy.get(field);
            if (by != null && by.size() > 1 || name != null && !name.equals(found)) return null;
            name = found;
            // an empty name marks a value the layouts disagree on
            other.valuesOf(field).forEach((code, value) -> values.merge(code, value, (a, b) -> a.equals(b) ? a : ""));
        }
        values.values().removeIf(String::isEmpty);
        return name == null ? null : unproven(name, values);
    }

    private static Setting unproven(String name, Map<String, String> values) {
        Setting made = new Setting();
        made.name = new Found(name, false);
        values.forEach((code, value) -> made.values.put(code, new Found(value, false)));
        return made;
    }

    /** The name for this version where names differ by version: its own, or the nearest version's, which is not proven. */
    private Found pick(Map<String, List<String>> by, String otherwise) {
        if (by == null) return new Found(otherwise, true);
        for (Map.Entry<String, List<String>> e : by.entrySet())
            if (e.getValue().contains(version)) return new Found(e.getKey(), true);
        if (!by.containsKey(otherwise)) return new Found(otherwise, false);
        String name = otherwise;
        long best = Long.MAX_VALUE;
        for (Map.Entry<String, List<String>> e : by.entrySet())
            for (String v : e.getValue()) {
                if (v.isEmpty()) continue;
                // on a tie the older version wins
                long apart = 2 * Math.abs(number(v) - number(version)) + (number(v) > number(version) ? 1 : 0);
                if (apart < best) {
                    best = apart;
                    name = e.getKey();
                }
            }
        return new Found(name, false);
    }

    private static long number(String version) {
        return Long.parseLong(version.replace("_", ""));
    }

    /** What the names call a group's layout: a short hash of its settings' fields in order. */
    static String layout(String[] fields) {
        try {
            byte[] hash = MessageDigest.getInstance("MD5")
                .digest(String.join(";", fields).replace('|', ':').getBytes(StandardCharsets.US_ASCII));
            return hex(hash).substring(0, 16).toLowerCase();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(Character.forDigit(b >> 4 & 15, 16)).append(Character.forDigit(b & 15, 16));
        return out.toString().toUpperCase();
    }
}
