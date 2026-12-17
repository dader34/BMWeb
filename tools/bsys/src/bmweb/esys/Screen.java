package bmweb.esys;

import java.awt.Frame;
import java.awt.GraphicsEnvironment;
import java.awt.Rectangle;
import javax.swing.Timer;

/** Keeps maximised windows filling the page when the page grows: the runtime only shrinks them. */
final class Screen {
    /** How often the page's size is looked at, ms. */
    private static final int CHECK_MS = 1000;

    private Screen() {}

    static void follow() {
        new Timer(CHECK_MS, e -> fit()).start();
    }

    private static void fit() {
        Rectangle page = GraphicsEnvironment.getLocalGraphicsEnvironment().getMaximumWindowBounds();
        for (Frame frame : Frame.getFrames())
            if (frame.isShowing() && (frame.getExtendedState() & Frame.MAXIMIZED_BOTH) == Frame.MAXIMIZED_BOTH
                    && !frame.getBounds().equals(page))
                frame.setBounds(page);
    }
}
