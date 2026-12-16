package javafx.application;

/** Stand-in for the JavaFX thread: its work runs on the Swing event thread. */
public final class Platform {
    private Platform() {}

    public static void runLater(Runnable r) { javax.swing.SwingUtilities.invokeLater(r); }

    public static boolean isFxApplicationThread() { return javax.swing.SwingUtilities.isEventDispatchThread(); }

    public static void setImplicitExit(boolean on) {}

    public static void exit() {}
}
