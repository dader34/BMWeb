package javafx.application;

import javafx.stage.Stage;

/** Stand-in for the JavaFX application start: runs the calling application's start on its own thread. */
public abstract class Application {
    public abstract void start(Stage primaryStage) throws Exception;

    public void init() throws Exception {}

    public void stop() throws Exception {}

    /** Starts the application class that called this, as JavaFX does. */
    public static void launch(String... args) {
        for (StackTraceElement frame : Thread.currentThread().getStackTrace()) {
            try {
                Class<?> c = Class.forName(frame.getClassName(), false, Thread.currentThread().getContextClassLoader());
                if (c != Application.class && Application.class.isAssignableFrom(c)) {
                    launch(c.asSubclass(Application.class), args);
                    return;
                }
            } catch (ClassNotFoundException e) {
                // a frame of a class this loader does not know is not the caller
            }
        }
        throw new RuntimeException("no application class called launch");
    }

    public static void launch(Class<? extends Application> appClass, String... args) {
        try {
            Application app = appClass.getDeclaredConstructor().newInstance();
            app.init();
            app.start(new Stage());
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }
}
