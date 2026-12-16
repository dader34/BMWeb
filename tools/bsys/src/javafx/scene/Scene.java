package javafx.scene;

/** Stand-in for a JavaFX scene. */
public class Scene {
    private final Parent root;

    public Scene(Parent root) { this.root = root; }

    public Scene(Parent root, double width, double height) { this.root = root; }

    public Parent getRoot() { return root; }
}
