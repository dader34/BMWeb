package javafx.stage;

import java.io.File;
import javax.swing.JFileChooser;

/** Stand-in: the program's ordinary folder dialog. */
public final class DirectoryChooser {
    private File folder;

    public void setInitialDirectory(File folder) { this.folder = folder; }

    public File showDialog(Window owner) {
        JFileChooser dialog = new JFileChooser(folder);
        dialog.setFileSelectionMode(JFileChooser.DIRECTORIES_ONLY);
        return dialog.showOpenDialog(null) == JFileChooser.APPROVE_OPTION ? dialog.getSelectedFile() : null;
    }
}
