package bmweb.esys;

import com.bmw.esys.domain.control.ConnectionLogic;
import com.bmw.psdz.api.data.TargetSelector;

/**
 * Does ahead of time the slow work the program's connection window would do
 * when first opened: the first target's bus list, which the program keeps.
 */
final class Warm {
    private Warm() {}

    /** Starts the work on a thread of its own. */
    static void start() {
        Thread work = new Thread(Warm::busList, "bmweb-warm");
        work.setDaemon(true);
        work.setPriority(Thread.MIN_PRIORITY);
        work.start();
    }

    private static void busList() {
        try {
            ConnectionLogic logic = ConnectionLogic.getInstance();
            TargetSelector[] targets = logic.getTargetSelectors();
            if (targets.length > 0) logic.getPreferredBusList(targets[0]);
        } catch (Exception e) {
            // the connection window does the work itself, and reports what fails
        }
    }
}
