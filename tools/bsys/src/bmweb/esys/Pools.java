package bmweb.esys;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Thread pools for the program's engine. */
public final class Pools {
    /** How long a thread without work stays, in ms. */
    private static final long IDLE_MS = 500;

    private Pools() {}

    /**
     * A pool that grows as needed and whose idle threads end at once. The
     * engine waits for every thread of its pool to end after each run, and
     * here an idle thread is not woken to end early.
     */
    public static ExecutorService shortLived() {
        return new ThreadPoolExecutor(0, Integer.MAX_VALUE, IDLE_MS, TimeUnit.MILLISECONDS, new SynchronousQueue<>());
    }
}
