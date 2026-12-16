package bmweb.esys;

import java.awt.Component;
import java.awt.Container;
import java.lang.reflect.Field;
import javax.swing.JComponent;
import javax.swing.JTabbedPane;
import javax.swing.border.TitledBorder;

/** Takes out of the program's Settings window and status bar what a browser cannot do. */
final class Settings {
    private static final String WINDOW = "com.bmw.esys.gui.control.options.DialogSettingOptions";
    /** Tabs left out, by the window's field for each: network proxy, programs on the computer, sign-in certificates and servers. */
    private static final String[] TABS_OUT = {
        "proxyTabViewController", "externalAppTabViewController", "authTabViewController",
        "securityServerTabViewController",
    };
    /** Group boxes left out, by tab and a field inside each: folders, other connection types, the update server. */
    private static final String[][] GROUPS_OUT = {
        {"programTabViewController", "jPanelDataDirectory"},
        {"connectionsTabViewController", "jTextFieldBasePort"},
        {"connectionsTabViewController", "jCheckBoxHttpServerActivation"},
        {"connectionsTabViewController", "jComboBoxVCPIConnection"},
    };
    /** Single options left out, by tab and field. */
    private static final String[][] FIELDS_OUT = {
        {"optionsTabViewController", "jCheckBoxShowWarningOtherProcesses"},
        {"optionsTabViewController", "jCheckBoxExtractTlsSecrets"},
    };
    /** Log level boxes left out while the logs are kept short, by tab and a field inside each. */
    private static final String[][] LOG_GROUPS = {
        {"programTabViewController", "jComboBoxEsysLogLevel"},
        {"programTabViewController", "jComboBoxPsdzLogLevel"},
        {"programTabViewController", "jPanelProDiasLogLevel"},
    };
    private static final String STATUS_BAR = "com.bmw.esys.gui.control.programframe.StatusBarPanel";
    /** Status bar parts left out: the sign-in to the maker's servers, what it reports, the update server. */
    private static final String[] STATUS_OUT = {
        "backendLoginButton", "statusLabelSec4DiagWenTokenValidity", "statusLabelSwlCockpitWenTokenValidity",
        "statusLabelSfaBackendConnection", "statusLabelSwlSecBackendConnection", "statusLabelSwlSecBackendInfo",
        "statuslabelSwlSecBackendCertInfo", "statusLabelHttpServer",
    };

    private Settings() {}

    /** Trims the status bar of the program's main window. */
    static void statusBar(Container window) {
        Component bar = find(window, STATUS_BAR);
        for (String out : STATUS_OUT) hide(part(bar, out));
        window.validate();
    }

    /** Trims a window if it is the Settings window, once. */
    static void trim(Container window) {
        if (!window.getClass().getName().equals(WINDOW)) return;
        JTabbedPane tabs = find(window, JTabbedPane.class.getName());
        if (tabs == null || tabs.getClientProperty(WINDOW) != null) return;
        tabs.putClientProperty(WINDOW, Boolean.TRUE);
        for (String[] group : GROUPS_OUT) hide(group(part(view(field(window, group[0])), group[1])));
        if (Logs.brief())
            for (String[] group : LOG_GROUPS) hide(group(part(view(field(window, group[0])), group[1])));
        for (String[] option : FIELDS_OUT) hide(part(view(field(window, option[0])), option[1]));
        for (String tab : TABS_OUT) {
            Object content = field(view(field(window, tab)), "tabView");
            if (content instanceof Component) tabs.remove((Component) content);
        }
        window.validate();
    }

    private static void hide(Component c) {
        if (c != null) c.setVisible(false);
    }

    /** The group box a component sits in, or the component itself outside one. */
    private static Component group(Component c) {
        for (Component at = c; at != null; at = at.getParent())
            if (at instanceof JComponent && ((JComponent) at).getBorder() instanceof TitledBorder) return at;
        return c;
    }

    /** A tab's view, from the tab's controller: its one field of a view class. */
    private static Object view(Object controller) {
        if (controller == null) return null;
        for (Field f : controller.getClass().getDeclaredFields())
            if (f.getType().getName().endsWith("TabView")) return field(controller, f.getName());
        return null;
    }

    private static Component part(Object of, String name) {
        Object value = field(of, name);
        return value instanceof Component ? (Component) value : null;
    }

    /** A field's value by name, from an object's class or one above it; null when another version of the program lacks it. */
    private static Object field(Object of, String name) {
        for (Class<?> c = of == null ? null : of.getClass(); c != null; c = c.getSuperclass()) {
            try {
                Field f = c.getDeclaredField(name);
                f.setAccessible(true);
                return f.get(of);
            } catch (ReflectiveOperationException e) {
                // not on this class: the one above is tried
            }
        }
        return null;
    }

    /** The first component of a class by name, in a component or below it. */
    @SuppressWarnings("unchecked")
    private static <T extends Component> T find(Component in, String className) {
        for (Class<?> c = in.getClass(); c != null; c = c.getSuperclass())
            if (c.getName().equals(className)) return (T) in;
        if (in instanceof Container)
            for (Component child : ((Container) in).getComponents()) {
                T found = find(child, className);
                if (found != null) return found;
            }
        return null;
    }
}
