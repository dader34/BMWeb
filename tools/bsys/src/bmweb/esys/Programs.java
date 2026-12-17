package bmweb.esys;

import java.awt.Desktop;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.util.Arrays;
import java.util.List;
import javax.imageio.ImageIO;
import javax.swing.JFrame;
import javax.swing.JOptionPane;
import javax.swing.SwingUtilities;
import com.bmw.esys.commons.exception.UserCanceledException;

/**
 * What the program does in place of starting programs on the computer, which
 * a browser cannot: web pages open in a new tab, its own restart reloads the
 * page, anything else says it is not available.
 */
public final class Programs {
    private static final String NOT_HERE = "B-Sys runs in the browser and cannot start programs on this computer.\n"
        + "To open a file in another program, save it to the computer first (Work files...).";
    private static final String DATA_FIXED = "The series data comes from the BMWeb mirrors and cannot be changed in the browser:\n"
        + "importing or deleting PDX containers is not available.";
    /** The program's own start scripts, which it runs to restart itself. */
    private static final String RESTART = "E-Sys.";

    private Programs() {}

    /** Stands in for Runtime.exec. */
    public static Process exec(Runtime runtime, String[] command) {
        return started(Arrays.asList(command));
    }

    /** Stands in for ProcessBuilder.start. */
    public static Process start(ProcessBuilder builder) {
        return started(builder.command());
    }

    /** Stands in for Desktop.open. */
    public static void open(Desktop desktop, File file) {
        say(NOT_HERE);
    }

    /** Stands in for Desktop.browse: a web page opens in a new tab. */
    public static void browse(Desktop desktop, URI uri) {
        String scheme = uri.getScheme();
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) Page.openTab(uri.toString());
        else say(NOT_HERE);
    }

    /** Says the series data cannot be changed; answers that the change is not to go on. */
    public static boolean seriesDataChanged() {
        say(DATA_FIXED);
        return false;
    }

    /** Says the series data cannot be changed, and cancels the import that was to change it. */
    public static void seriesDataImport() throws UserCanceledException {
        say(DATA_FIXED);
        throw new UserCanceledException();
    }

    /** A picture of a window, as the program's report takes one, drawn from the window itself. */
    public static File screenshot(JFrame window, File folder) throws IOException {
        BufferedImage image = new BufferedImage(Math.max(1, window.getWidth()), Math.max(1, window.getHeight()), BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        try {
            window.paint(g);
        } finally {
            g.dispose();
        }
        File file = File.createTempFile("screenshot", ".png", folder);
        ImageIO.write(image, "png", file);
        return file;
    }

    private static Process started(List<String> command) {
        if (command.stream().anyMatch(part -> part.contains(RESTART))) Page.restartOnExit();
        else say(NOT_HERE);
        return new Ended();
    }

    private static void say(String text) {
        Runnable show = () -> JOptionPane.showMessageDialog(null, text, "B-Sys", JOptionPane.INFORMATION_MESSAGE);
        if (SwingUtilities.isEventDispatchThread()) show.run();
        else SwingUtilities.invokeLater(show);
    }

    /** A process that has already ended, with nothing to read. */
    private static final class Ended extends Process {
        @Override public OutputStream getOutputStream() { return OutputStream.nullOutputStream(); }

        @Override public InputStream getInputStream() { return new ByteArrayInputStream(new byte[0]); }

        @Override public InputStream getErrorStream() { return new ByteArrayInputStream(new byte[0]); }

        @Override public int waitFor() { return 1; }

        @Override public int exitValue() { return 1; }

        @Override public void destroy() {}
    }
}
