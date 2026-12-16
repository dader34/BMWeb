package javafx.util;

import java.io.Serializable;
import java.util.Objects;

/** A key and a value, as JavaFX's Pair. */
public class Pair<K, V> implements Serializable {
    private final K key;
    private final V value;

    public Pair(K key, V value) { this.key = key; this.value = value; }

    public K getKey() { return key; }

    public V getValue() { return value; }

    @Override public String toString() { return key + "=" + value; }

    @Override public int hashCode() { return Objects.hash(key, value); }

    @Override public boolean equals(Object o) {
        return o instanceof Pair && Objects.equals(key, ((Pair<?, ?>) o).key) && Objects.equals(value, ((Pair<?, ?>) o).value);
    }
}
