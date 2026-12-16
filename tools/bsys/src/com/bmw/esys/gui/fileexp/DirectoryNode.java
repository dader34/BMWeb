package com.bmw.esys.gui.fileexp;

import java.awt.datatransfer.DataFlavor;
import java.awt.datatransfer.Transferable;
import java.awt.datatransfer.UnsupportedFlavorException;
import java.io.File;
import java.util.Enumeration;
import java.util.List;
import javax.swing.tree.DefaultMutableTreeNode;
import javax.swing.tree.MutableTreeNode;
import javax.swing.tree.TreeNode;

/**
 * A folder in the explorers' folder tree. Stands in for the program's own,
 * which reads every folder below it at once; this one reads a folder when the
 * tree first asks for what is in it.
 */
public class DirectoryNode extends DefaultMutableTreeNode implements Transferable {
    /** The lower-case names of the folders shown, as a pattern; null shows all. */
    private final String shown;
    private boolean read;

    public DirectoryNode(File folder) {
        this(folder, null);
    }

    public DirectoryNode(File folder, String shown) {
        super(folder);
        this.shown = shown;
    }

    private File folder() {
        return (File) getUserObject();
    }

    /** Adds the folders inside this one, once. */
    private void read() {
        if (read) return;
        read = true;
        File[] files = folder().listFiles();
        if (files == null) return;
        for (File file : files)
            if (file.isDirectory() && (shown == null || file.getName().toLowerCase().matches(shown)))
                super.insert(new DirectoryNode(file, shown), super.getChildCount());
    }

    /** Whether a node is one of the folders already here. */
    private boolean has(MutableTreeNode node) {
        if (!(node instanceof DirectoryNode)) return false;
        for (int i = 0; i < super.getChildCount(); i++)
            if (((DirectoryNode) super.getChildAt(i)).folder().equals(((DirectoryNode) node).folder())) return true;
        return false;
    }

    @Override
    public void insert(MutableTreeNode node, int index) {
        read();
        if (!has(node)) super.insert(node, Math.min(index, super.getChildCount()));
    }

    @Override
    public int getChildCount() {
        read();
        return super.getChildCount();
    }

    @Override
    public TreeNode getChildAt(int index) {
        read();
        return super.getChildAt(index);
    }

    @Override
    public Enumeration<TreeNode> children() {
        read();
        return super.children();
    }

    /** A folder not read yet is shown as one that can be opened. */
    @Override
    public boolean isLeaf() {
        return read && super.isLeaf();
    }

    @Override
    public final String toString() {
        return folder().getName();
    }

    @Override
    public final boolean isDataFlavorSupported(DataFlavor flavor) {
        return DataFlavor.javaFileListFlavor.equals(flavor);
    }

    @Override
    public final Object getTransferData(DataFlavor flavor) throws UnsupportedFlavorException {
        if (!isDataFlavorSupported(flavor)) throw new UnsupportedFlavorException(flavor);
        return List.of(folder());
    }

    @Override
    public final DataFlavor[] getTransferDataFlavors() {
        return new DataFlavor[] {DataFlavor.javaFileListFlavor};
    }
}
