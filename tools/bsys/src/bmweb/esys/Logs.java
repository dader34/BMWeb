package bmweb.esys;

import org.apache.logging.log4j.Level;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.core.Filter;
import org.apache.logging.log4j.core.LoggerContext;
import org.apache.logging.log4j.core.config.Configuration;
import org.apache.logging.log4j.core.filter.ThresholdFilter;

/**
 * Keeps the program's logs to warnings and errors: the full trace it writes
 * by default makes every step many times slower in a browser. Started with
 * the Java property bmweb.log=full, the program logs as its settings say.
 */
final class Logs {
    /** The logging set-up the limit was last put on. */
    private static Configuration limited;

    private Logs() {}

    /** Whether the logs are kept short. */
    static boolean brief() {
        return !"full".equals(System.getProperty("bmweb.log"));
    }

    /** Puts the limit on the program's logging set-up, again if the program has replaced it. */
    static void limit() {
        if (!brief()) return;
        LoggerContext context = (LoggerContext) LogManager.getContext(false);
        Configuration now = context.getConfiguration();
        if (now == limited) return;
        now.addFilter(ThresholdFilter.createFilter(Level.WARN, Filter.Result.NEUTRAL, Filter.Result.DENY));
        context.updateLoggers();
        limited = now;
    }
}
