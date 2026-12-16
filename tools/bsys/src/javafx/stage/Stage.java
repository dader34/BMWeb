package javafx.stage;

import javafx.scene.Scene;

/** Stand-in for a JavaFX stage: holds its scene, shows nothing. */
public class Stage extends Window {
    private Scene scene;

    public void setScene(Scene s) { scene = s; }

    public Scene getScene() { return scene; }

    public void show() {}

    public void close() {}

    public void setTitle(String t) {}
}
