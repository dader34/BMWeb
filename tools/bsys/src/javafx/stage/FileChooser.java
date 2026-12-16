package javafx.stage;

import java.io.File;
import java.util.List;
import javafx.collections.ObservableList;
import javax.swing.JFileChooser;
import javax.swing.filechooser.FileNameExtensionFilter;

/** Stand-in: the program's ordinary file dialog. */
public final class FileChooser {
    public static final class ExtensionFilter {
        private final String description;
        private final String[] extensions;

        public ExtensionFilter(String description, String... extensions) {
            this.description = description;
            this.extensions = extensions;
        }

        public ExtensionFilter(String description, List<String> extensions) {
            this(description, extensions.toArray(new String[0]));
        }

        /** The same filter for the ordinary dialog; null when it lets every file through. */
        javax.swing.filechooser.FileFilter plain() {
            String[] ends = new String[extensions.length];
            for (int i = 0; i < ends.length; i++) {
                String end = extensions[i].substring(extensions[i].lastIndexOf('.') + 1);
                if (end.isEmpty() || end.contains("*")) return null;
                ends[i] = end;
            }
            return ends.length == 0 ? null : new FileNameExtensionFilter(description, ends);
        }
    }

    private final ObservableList<ExtensionFilter> filters = new ObservableList<>();
    private ExtensionFilter selected;
    private File folder;

    public void setInitialDirectory(File folder) { this.folder = folder; }

    public void setSelectedExtensionFilter(ExtensionFilter filter) { selected = filter; }

    public ObservableList<ExtensionFilter> getExtensionFilters() { return filters; }

    private JFileChooser dialog() {
        JFileChooser dialog = new JFileChooser(folder);
        for (ExtensionFilter filter : filters)
            if (filter.plain() != null) dialog.addChoosableFileFilter(filter.plain());
        if (selected != null && selected.plain() != null) dialog.setFileFilter(selected.plain());
        return dialog;
    }

    public File showOpenDialog(Window owner) {
        JFileChooser dialog = dialog();
        return dialog.showOpenDialog(null) == JFileChooser.APPROVE_OPTION ? dialog.getSelectedFile() : null;
    }

    public File showSaveDialog(Window owner) {
        JFileChooser dialog = dialog();
        return dialog.showSaveDialog(null) == JFileChooser.APPROVE_OPTION ? dialog.getSelectedFile() : null;
    }
}
