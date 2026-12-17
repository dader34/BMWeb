package bmweb.esys;

import java.awt.Component;
import java.awt.Container;
import java.lang.reflect.Field;
import java.awt.event.ContainerAdapter;
import java.awt.event.ContainerEvent;
import javax.swing.AbstractButton;
import javax.swing.JComponent;
import javax.swing.JSeparator;
import javax.swing.SwingUtilities;

/** Takes Help and Report out of the program's main window: its menus and the toolbar's help button. */
final class Menus {
    private static final String MENU_BAR = "com.bmw.esys.gui.control.programframe.MenubarView";
    private static final String TOOL_BAR = "com.bmw.esys.gui.control.programframe.ToolbarView";
    /** The menus left out, by the menu bar's field for each. */
    private static final String[] MENUS_OUT = {"menuHelp", "menuReport"};

    private Menus() {}

    /** Trims a window if it holds the program's menu bar or toolbar. */
    static void trim(Container window) {
        Component bar = find(window, MENU_BAR);
        if (bar != null)
            for (String name : MENUS_OUT) {
                Object menu = field(bar, name);
                if (menu instanceof Component) ((Component) menu).setVisible(false);
            }
        Component tools = find(window, TOOL_BAR);
        if (tools == null) return;
        Object help = field(tools, "actionHelp");
        if (help == null) return;
        hideButton((Container) tools, help);
        // each screen rebuilds the toolbar: the help button is hidden again whenever buttons are added
        JComponent toolbar = (JComponent) tools;
        if (toolbar.getClientProperty(TOOL_BAR) != null) return;
        toolbar.putClientProperty(TOOL_BAR, Boolean.TRUE);
        watch(toolbar, () -> hideButton(toolbar, help));
    }

    /** Runs a task after anything is added to a container or one inside it. */
    private static void watch(Container in, Runnable task) {
        in.addContainerListener(new ContainerAdapter() {
            @Override
            public void componentAdded(ContainerEvent e) {
                if (e.getChild() instanceof Container) watch((Container) e.getChild(), task);
                SwingUtilities.invokeLater(task);
            }
        });
        for (Component c : in.getComponents())
            if (c instanceof Container) watch((Container) c, task);
    }

    /** Hides the toolbar's button for an action, and the separator in front of it. */
    private static void hideButton(Container tools, Object action) {
        Component[] parts = tools.getComponents();
        for (int i = 0; i < parts.length; i++) {
            if (parts[i] instanceof AbstractButton && ((AbstractButton) parts[i]).getAction() == action) {
                parts[i].setVisible(false);
                if (i > 0 && parts[i - 1] instanceof JSeparator) parts[i - 1].setVisible(false);
            } else if (parts[i] instanceof Container) {
                hideButton((Container) parts[i], action);
            }
        }
    }

    /** The first component of a class, by name, in a window. */
    private static Component find(Component in, String className) {
        if (in.getClass().getName().equals(className)) return in;
        if (!(in instanceof Container)) return null;
        for (Component c : ((Container) in).getComponents()) {
            Component hit = find(c, className);
            if (hit != null) return hit;
        }
        return null;
    }

    /** A field's value by name, from an object's class or one above it; null when the program lacks it. */
    private static Object field(Object of, String name) {
        for (Class<?> c = of.getClass(); c != null; c = c.getSuperclass()) {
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
}
