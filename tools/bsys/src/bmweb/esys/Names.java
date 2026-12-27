package bmweb.esys;

import com.bmw.esys.domain.jaxb.caf1.Caf1;
import com.bmw.esys.domain.jaxb.caf1.TData;
import com.bmw.esys.domain.jaxb.caf1.TFunction;
import com.bmw.esys.domain.jaxb.caf1.TStorageInfo;
import com.bmw.esys.domain.jaxb.caf1.TSWEIdent;
import com.bmw.esys.domain.jaxb.caf1.TValue;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import javax.swing.tree.DefaultMutableTreeNode;
import javax.swing.tree.TreeNode;

/**
 * Shows names for the coding data's unnamed groups, settings and values in the
 * CAF viewer and the FDL editor. Only the text on screen changes: E-Sys picks
 * values and writes files by the names in the data, so the data must stay as it is.
 */
public final class Names {
    /** The names of the coding data's system groups; no other group is shown with one. */
    private static final Set<String> SYSTEM_GROUPS = Set.of("TL_ID", "CAF_ID", "SIGNATURE");

    /** The names of each open tree, by its root. */
    private static final Map<TreeNode, Names> OPEN = new WeakHashMap<>();

    private final NameBook book;
    /** What each group, setting and value is shown as; groups are done when first shown. */
    private final Map<Object, String> shown = new IdentityHashMap<>();
    private final Map<Object, Boolean> done = new IdentityHashMap<>();

    private Names(NameBook book) {
        this.book = book;
    }

    /** A tree node's text: the program's own, or with a name where the data has none. */
    public static String label(DefaultMutableTreeNode node, String text) {
        Object item = node.getUserObject();
        if (!(item instanceof TData.Datagroup || item instanceof TFunction || item instanceof TFunction.CondParam)) return text;
        try {
            TData.Datagroup group = null;
            TreeNode root = node;
            for (TreeNode at = node; at != null; at = at.getParent()) {
                root = at;
                Object of = ((DefaultMutableTreeNode) at).getUserObject();
                if (of instanceof TData.Datagroup) group = (TData.Datagroup) of;
            }
            Object caf = ((DefaultMutableTreeNode) root).getUserObject();
            // a tree still being built has no root yet
            if (group == null || !(caf instanceof Caf1)) return text;
            String name = of(root, (Caf1) caf).name(group, item);
            if (name == null) return text;
            return item == group ? group.getAddress() + " " + name + ", " + group.getUnits() : name;
        } catch (RuntimeException e) {
            // the tree must open whatever the names say
            return text;
        }
    }

    private static synchronized Names of(TreeNode root, Caf1 caf) {
        Names names = OPEN.get(root);
        if (names == null) {
            TSWEIdent ident = caf.getSweHeader().getCafIdent();
            names = new Names(NameBook.of(padded(ident.getId(), 8), padded(ident.getMainVersion(), 3)
                + "_" + padded(ident.getSubVersion(), 3) + "_" + padded(ident.getPatchVersion(), 3)));
            OPEN.put(root, names);
        }
        return names;
    }

    private synchronized String name(TData.Datagroup group, Object item) {
        if (done.put(group, Boolean.TRUE) == null) nameGroup(group);
        return shown.get(item);
    }

    /** Names a group, its settings and their values where they have no name of their own. */
    private void nameGroup(TData.Datagroup group) {
        // the coding library finds these groups by name
        if ("SYSTEM".equalsIgnoreCase(String.valueOf(group.getDatagroupClass()))) return;
        String address = group.getAddress().toUpperCase();
        List<? extends TFunction> functions = group.getFunction();
        String[] fields = new String[functions.size()];
        for (int i = 0; i < fields.length; i++) fields[i] = field(functions.get(i).getStorageInfo());
        String layout = NameBook.layout(fields);
        if (unnamed(group.getName())) {
            NameBook.Found found = book.group(address, layout);
            if (found != null && !SYSTEM_GROUPS.contains(found.name)) shown.put(group, found.marked());
        }
        for (int i = 0; i < fields.length; i++) nameSetting(address, layout, fields, i, functions.get(i));
    }

    private void nameSetting(String address, String layout, String[] fields, int at, TFunction function) {
        List<TFunction.CondParam> values = function.getCondParam();
        Set<String> codes = new HashSet<>();
        for (TFunction.CondParam value : values) codes.add(hex(value.getValues()));
        codes.remove("");
        boolean unnamed = unnamed(function.getName());
        NameBook.Setting setting = book.setting(address, layout, fields[at], fields.length == 1, codes,
            hex(function.getDefVal()), unnamed ? null : function.getName());
        if (unnamed && setting.name != null) shown.put(function, setting.name.marked());
        boolean marked = unnamed && setting.name != null && !setting.name.proven;
        for (TFunction.CondParam value : values) {
            NameBook.Found found = setting.values.get(hex(value.getValues()));
            String own = value.getParamName();
            if (found == null || !unnamedValue(own)) continue;
            // a value under a marked setting is not marked again
            String name = marked ? found.name : found.marked();
            shown.put(value, unnamed(own) ? name : own + " " + name);
        }
    }

    private static boolean unnamed(String name) {
        return name == null || name.isEmpty() || name.equals(".");
    }

    /** Whether a value has only a number, as wert_02. */
    private static boolean unnamedValue(String name) {
        return unnamed(name) || name.matches("wert_\\d+");
    }

    /** Where a setting is stored: start|end|mask. */
    private static String field(TStorageInfo at) {
        int start = at == null || at.getStart() == null ? 0 : at.getStart().intValue();
        int end = at == null || at.getEnd() == null ? start : at.getEnd().intValue();
        String mask = at == null || at.getMask() == null || at.getMask().getValue() == null ? "11111111b" : at.getMask().getValue();
        return start + "|" + end + "|" + mask.trim().toLowerCase();
    }

    private static String hex(TValue value) {
        StringBuilder out = new StringBuilder();
        if (value != null)
            for (TValue.UnitVal unit : value.getUnitVal())
                if (unit.getValue() != null) out.append(NameBook.hex(unit.getValue()));
        return out.toString();
    }

    private static String padded(String number, int length) {
        String text = number == null ? "" : number.toUpperCase();
        return "0".repeat(Math.max(0, length - text.length())) + text;
    }
}
