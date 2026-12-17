package bmweb.esys;

import java.awt.AWTEvent;
import java.awt.Component;
import java.awt.Container;
import java.awt.Frame;
import java.awt.Toolkit;
import java.awt.Window;
import java.awt.event.MouseEvent;
import java.awt.event.MouseWheelEvent;
import java.io.File;
import java.io.IOException;
import java.net.Socket;
import javax.swing.JFileChooser;
import javax.swing.JFrame;
import javax.swing.JMenu;
import javax.swing.JMenuBar;
import javax.swing.JMenuItem;
import javax.swing.JScrollPane;
import javax.swing.MenuSelectionManager;
import javax.swing.Scrollable;
import javax.swing.SwingUtilities;
import javax.swing.UIManager;
import com.bmw.esys.commons.util.SystemUtils;

/** Starts a program with its TCP connections carried by the page: Start MAIN-CLASS [args]. */
public final class Start {
    /** Pixels a wheel step moves a scrolling area that names no step of its own. */
    private static final int WHEEL_STEP = 16;
    private static final String WORK_FILES = "Work files...";

    private Start() {}

    /** Tells the page the program's first window is on screen. */
    private static native void shown();

    /** Called by the program once its main window is up. */
    public static void windowShown() {
        Toolkit.getDefaultToolkit().addAWTEventListener(Start::seen,
            AWTEvent.MOUSE_EVENT_MASK | AWTEvent.MOUSE_WHEEL_EVENT_MASK | AWTEvent.WINDOW_EVENT_MASK | AWTEvent.WINDOW_FOCUS_EVENT_MASK);
        Logs.limit();
        treeSelection();
        for (Frame frame : Frame.getFrames()) {
            workFilesEntry(frame);
            Settings.statusBar(frame);
            Menus.trim(frame);
        }
        shown();
        WorkFiles.menus();
        Screen.follow();
        Warm.start();
    }

    /** Gives the wheel a usable step, right-clicks their menus, file dialogs their work file buttons, the File menu its entry; trims Settings, Open Connection and the Help and Report menus. */
    private static void seen(AWTEvent event) {
        if (event instanceof MouseWheelEvent) {
            Component at = ((MouseWheelEvent) event).getComponent();
            JScrollPane pane = at instanceof JScrollPane ? (JScrollPane) at
                : (JScrollPane) SwingUtilities.getAncestorOfClass(JScrollPane.class, at);
            if (pane == null || pane.getViewport().getView() instanceof Scrollable) return;
            if (pane.getVerticalScrollBar().getUnitIncrement() < WHEEL_STEP)
                pane.getVerticalScrollBar().setUnitIncrement(WHEEL_STEP);
        } else if (event instanceof MouseEvent) {
            menuOnRelease((MouseEvent) event);
        } else if (event.getSource() instanceof Window) {
            // any window event will do: each step leaves a window it has done alone
            Window window = (Window) event.getSource();
            if (fileDialogs(window)) window.pack();
            Settings.trim(window);
            Connection.trim(window);
            Menus.trim(window);
            if (window instanceof Frame) workFilesEntry((Frame) window);
        }
    }

    /** Keeps the selected row of a tree readable while the tree is not the one typed in: the program draws its rows for one that is. */
    private static void treeSelection() {
        UIManager.put("Tree.selectionInactiveBackground", UIManager.getColor("Tree.selectionBackground"));
        UIManager.put("Tree.selectionInactiveForeground", UIManager.getColor("Tree.selectionForeground"));
    }

    /**
     * Lets a right-click open a menu when the button is let go, as on Windows,
     * where pressing it has opened none: some of the program's lists wait for that.
     */
    private static void menuOnRelease(MouseEvent e) {
        if (e.getID() != MouseEvent.MOUSE_RELEASED || e.isPopupTrigger() || !SwingUtilities.isRightMouseButton(e)) return;
        if (MenuSelectionManager.defaultManager().getSelectedPath().length > 0) return;
        e.getComponent().dispatchEvent(new MouseEvent(e.getComponent(), e.getID(), e.getWhen(), e.getModifiersEx(),
            e.getX(), e.getY(), e.getClickCount(), true, e.getButton()));
    }

    /** Gives the file dialogs in a window their work file buttons; whether any was new. */
    private static boolean fileDialogs(Container in) {
        boolean added = false;
        for (Component c : in.getComponents()) {
            if (c instanceof JFileChooser) added |= WorkFiles.beside((JFileChooser) c);
            else if (c instanceof Container) added |= fileDialogs((Container) c);
        }
        return added;
    }

    /** Adds Work files... to the first menu of a window's menu bar, once. */
    private static void workFilesEntry(Frame frame) {
        JMenuBar bar = frame instanceof JFrame ? ((JFrame) frame).getJMenuBar() : null;
        JMenu menu = bar == null || bar.getMenuCount() == 0 ? null : bar.getMenu(0);
        if (menu == null) return;
        for (Component c : menu.getMenuComponents())
            if (c instanceof JMenuItem && WORK_FILES.equals(((JMenuItem) c).getText())) return;
        JMenuItem entry = new JMenuItem(WORK_FILES);
        entry.addActionListener(e -> WorkFiles.show(frame));
        menu.insert(entry, 0);
    }

    /**
     * Gives the program's folder the files it checks to tell it is installed;
     * without them it does not save its settings on closing.
     */
    private static void installed() {
        File folder = new File(System.getProperty("user.dir"), "../..");
        try {
            new File(folder, "doc").mkdirs();
            new File(folder, SystemUtils.isUnix() ? "E-Sys.sh" : "E-Sys.bat").createNewFile();
            if (!SystemUtils.isUnix()) new File(folder, "unins000.exe").createNewFile();
        } catch (IOException e) {
            // the settings are then not saved on closing
        }
    }

    public static void main(String[] args) throws Exception {
        installed();
        Socket.setSocketImplFactory(BridgeSocketImpl::new);
        Logs.limit();
        String[] rest = new String[args.length - 1];
        System.arraycopy(args, 1, rest, 0, rest.length);
        Class.forName(args[0]).getMethod("main", String[].class).invoke(null, (Object) rest);
    }
}
