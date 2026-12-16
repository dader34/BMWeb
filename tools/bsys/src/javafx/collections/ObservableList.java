package javafx.collections;

/** Stand-in: a plain list. */
public class ObservableList<E> extends java.util.ArrayList<E> {
    @SafeVarargs
    public final boolean addAll(E... items) { return java.util.Collections.addAll(this, items); }
}
