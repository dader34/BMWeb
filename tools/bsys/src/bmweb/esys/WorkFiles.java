package bmweb.esys;

import java.awt.BorderLayout;
import java.awt.Component;
import java.awt.FlowLayout;
import java.awt.Frame;
import java.awt.GridLayout;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.util.Arrays;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import javax.swing.BorderFactory;
import javax.swing.JButton;
import javax.swing.JComponent;
import javax.swing.JDialog;
import javax.swing.JFileChooser;
import javax.swing.JMenuItem;
import javax.swing.JOptionPane;
import javax.swing.JPanel;
import javax.swing.JPopupMenu;
import javax.swing.JTable;
import javax.swing.Icon;
import javax.swing.JTree;
import javax.swing.MenuElement;
import javax.swing.MenuSelectionManager;
import javax.swing.filechooser.FileSystemView;
import javax.swing.tree.DefaultMutableTreeNode;

/**
 * The program's work files: its data folder, kept by the browser. Files come
 * in from the computer and go back to it through two buttons, here and
 * beside every file dialog of the program, and through the right-click menus
 * of its file lists.
 */
public final class WorkFiles {
    /** The folder the work files are in. */
    public static final File ROOT = new File("/files/data");
    /** The Java runtime's own folders: files saved in the first are lost, the second is not the computer's. */
    private static final List<File> RUNTIME_FOLDERS = List.of(new File("/files/uploads"), new File("/files/downloads"));
    /** Marks a menu that has its "Save to computer" entry. */
    private static final String ENTRY = "bmweb.save";

    private WorkFiles() {}

    /** Brings a file from the computer into the folder a file dialog shows, and selects it. */
    private static void add(JFileChooser chooser) {
        String name = Page.pickFile();
        if (name == null) return;
        try {
            byte[] data = new byte[Page.pickedSize()];
            Page.pickedRead(data);
            File file = new File(chooser.getCurrentDirectory(), name);
            Files.write(file.toPath(), data);
            chooser.rescanCurrentDirectory();
            chooser.setSelectedFile(file);
        } catch (Exception e) {
            JOptionPane.showMessageDialog(chooser, "The file could not be added: " + e.getMessage());
        }
    }

    /** Hands the file selected in a file dialog to the browser to download. */
    private static void toComputer(JFileChooser chooser) {
        File file = chooser.getSelectedFile();
        if (file == null || !file.isFile()) JOptionPane.showMessageDialog(chooser, "Select a file first.");
        else toComputer(chooser, List.of(file));
    }

    /** Hands files to the browser to download: one file as it is, anything else as one zip. */
    private static void toComputer(Component over, List<File> files) {
        if (files.isEmpty()) return;
        File first = files.get(0);
        try {
            if (files.size() == 1 && first.isFile()) {
                Page.download(first.getName(), Files.readAllBytes(first.toPath()));
                return;
            }
            for (File file : files)
                if (file.isDirectory() && !file.canWrite()) {
                    JOptionPane.showMessageDialog(over, "A series data folder is too large to save. Save its files instead.");
                    return;
                }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
                for (File file : files) zip(zip, file, file.getName());
            }
            String name = files.size() == 1 ? first.getName() : first.getParentFile().getName();
            Page.download(name + ".zip", bytes.toByteArray());
        } catch (Exception e) {
            JOptionPane.showMessageDialog(over, "The file could not be saved: " + e.getMessage());
        }
    }

    /** Adds a file, or a folder with everything in it, to a zip under a name. */
    private static void zip(ZipOutputStream zip, File file, String name) throws IOException {
        if (file.isDirectory()) {
            zip.putNextEntry(new ZipEntry(name + "/"));
            zip.closeEntry();
            File[] inside = file.listFiles();
            if (inside != null) for (File f : inside) zip(zip, f, name + "/" + f.getName());
        } else {
            zip.putNextEntry(new ZipEntry(name));
            zip.write(Files.readAllBytes(file.toPath()));
            zip.closeEntry();
        }
    }

    /** Puts "Save to computer" in the right-click menus of the program's folder trees and file tables. */
    public static void menus() {
        MenuSelectionManager menus = MenuSelectionManager.defaultManager();
        menus.addChangeListener(e -> {
            MenuElement[] open = menus.getSelectedPath();
            if (open.length == 1 && open[0] instanceof JPopupMenu) entry((JPopupMenu) open[0]);
        });
    }

    /** Adds the entry to a menu opened on a list of files, once. */
    private static void entry(JPopupMenu menu) {
        Component on = menu.getInvoker();
        if (menu.getClientProperty(ENTRY) != null) return;
        menu.putClientProperty(ENTRY, true);
        if (!listsFiles(on)) return;
        JMenuItem save = new JMenuItem("Save to computer");
        save.addActionListener(e -> toComputer(on, on instanceof JTree ? folder((JTree) on) : rows((JTable) on)));
        menu.addSeparator();
        menu.add(save);
        menu.pack();
    }

    /** Whether a component is a tree of folders or a table with a column of files. */
    private static boolean listsFiles(Component on) {
        if (on instanceof JTree) {
            Object root = ((JTree) on).getModel().getRoot();
            return root instanceof DefaultMutableTreeNode && ((DefaultMutableTreeNode) root).getUserObject() instanceof File;
        }
        if (!(on instanceof JTable)) return false;
        JTable table = (JTable) on;
        for (int column = 0; column < table.getColumnCount(); column++)
            if (File.class.isAssignableFrom(table.getColumnClass(column))) return true;
        return false;
    }

    /** The folder selected in a tree. */
    private static List<File> folder(JTree tree) {
        Object node = tree.getLastSelectedPathComponent();
        Object folder = node instanceof DefaultMutableTreeNode ? ((DefaultMutableTreeNode) node).getUserObject() : null;
        return folder instanceof File ? List.of((File) folder) : List.of();
    }

    /** The files of a table's selected rows. */
    private static List<File> rows(JTable table) {
        List<File> files = new ArrayList<>();
        for (int row : table.getSelectedRows())
            for (int column = 0; column < table.getColumnCount(); column++)
                if (table.getValueAt(row, column) instanceof File) files.add((File) table.getValueAt(row, column));
        return files;
    }

    /** Puts the two buttons beside a file dialog that has nothing there, and opens it on the work files in place of the storage above them; whether it did. */
    public static boolean beside(JFileChooser chooser) {
        if (chooser.getAccessory() != null) return false;
        chooser.setFileSystemView(new WithoutRuntimeFolders(chooser.getFileSystemView()));
        if (ROOT.getParentFile().equals(chooser.getCurrentDirectory())) chooser.setCurrentDirectory(ROOT);
        JButton add = new JButton("Add file from computer...");
        add.addActionListener(e -> add(chooser));
        JButton save = new JButton("Save to computer");
        save.addActionListener(e -> toComputer(chooser));
        JPanel buttons = new JPanel(new GridLayout(2, 1, 0, 6));
        buttons.add(add);
        buttons.add(save);
        JPanel side = new JPanel(new BorderLayout());
        side.setBorder(BorderFactory.createEmptyBorder(0, 8, 0, 0));
        side.add(buttons, BorderLayout.NORTH);
        chooser.setAccessory(side);
        return true;
    }

    /** The files a dialog lists, without the runtime's own folders. */
    private static final class WithoutRuntimeFolders extends FileSystemView {
        private final FileSystemView view;

        WithoutRuntimeFolders(FileSystemView view) {
            this.view = view;
        }

        @Override
        public File[] getFiles(File dir, boolean useFileHiding) {
            return Arrays.stream(view.getFiles(dir, useFileHiding)).filter(f -> !RUNTIME_FOLDERS.contains(f)).toArray(File[]::new);
        }

        @Override
        public boolean isHiddenFile(File f) {
            return RUNTIME_FOLDERS.contains(f) || view.isHiddenFile(f);
        }

        @Override
        public File createNewFolder(File in) throws IOException {
            return view.createNewFolder(in);
        }

        @Override
        public File[] getRoots() {
            return view.getRoots();
        }

        @Override
        public File getHomeDirectory() {
            return view.getHomeDirectory();
        }

        @Override
        public File getDefaultDirectory() {
            return view.getDefaultDirectory();
        }

        @Override
        public File getParentDirectory(File f) {
            return view.getParentDirectory(f);
        }

        @Override
        public boolean isRoot(File f) {
            return view.isRoot(f);
        }

        @Override
        public Boolean isTraversable(File f) {
            return view.isTraversable(f);
        }

        @Override
        public String getSystemDisplayName(File f) {
            return view.getSystemDisplayName(f);
        }

        @Override
        public Icon getSystemIcon(File f) {
            return view.getSystemIcon(f);
        }
    }

    /** Shows the Work files window. */
    public static void show(Frame owner) {
        JDialog window = new JDialog(owner, "Work files", true);
        JFileChooser files = new JFileChooser(ROOT);
        files.setControlButtonsAreShown(false);
        beside(files);
        JButton close = new JButton("Close");
        close.addActionListener(e -> window.dispose());
        JComponent foot = new JPanel(new FlowLayout(FlowLayout.RIGHT));
        foot.add(close);
        window.add(files, BorderLayout.CENTER);
        window.add(foot, BorderLayout.SOUTH);
        window.pack();
        window.setLocationRelativeTo(owner);
        window.setVisible(true);
    }
}
