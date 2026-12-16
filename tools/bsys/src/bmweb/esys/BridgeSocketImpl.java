package bmweb.esys;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.net.SocketException;
import java.net.SocketImpl;
import java.net.SocketOptions;
import java.net.SocketTimeoutException;
import java.util.HashMap;
import java.util.Map;

/**
 * A TCP socket carried by the page: the page opens the connection through
 * BMWeb's gateway program and passes the bytes both ways.
 */
public class BridgeSocketImpl extends SocketImpl {
    /** What the page answers a read with when nothing came in time, and when the connection has ended. */
    private static final int TIMED_OUT = -2, ENDED = -1;

    private int id = -1;
    private final Map<Integer, Object> options = new HashMap<>();

    /** Opens a connection; answers its number, or a negative number when it could not be opened. */
    private static native int open(String host, int port, int timeoutMs);

    /** Reads up to len bytes into buf; answers how many, ENDED or TIMED_OUT. timeoutMs 0 waits without limit. */
    private static native int read(int id, byte[] buf, int off, int len, int timeoutMs);

    private static native void write(int id, byte[] buf, int off, int len);

    private static native int waiting(int id);

    private static native void shut(int id);

    @Override protected void create(boolean stream) throws IOException {
        if (!stream) throw new SocketException("only stream sockets are carried");
    }

    @Override protected void connect(String host, int port) throws IOException { open(host, port, 0, true); }

    @Override protected void connect(InetAddress address, int port) throws IOException { open(address.getHostAddress(), port, 0, true); }

    @Override protected void connect(SocketAddress address, int timeout) throws IOException {
        InetSocketAddress to = (InetSocketAddress) address;
        open(to.getAddress() != null ? to.getAddress().getHostAddress() : to.getHostString(), to.getPort(), timeout, true);
    }

    private void open(String host, int port, int timeout, boolean unused) throws IOException {
        id = open(host, port, timeout);
        if (id < 0) throw new java.net.ConnectException("no connection to " + host + ":" + port + " through the gateway");
        this.port = port;
        try { this.address = InetAddress.getByName(host); } catch (IOException e) { /* a name the page resolved */ }
    }

    @Override protected void bind(InetAddress host, int port) {}

    @Override protected void listen(int backlog) throws IOException { throw new SocketException("listening is not carried"); }

    @Override protected void accept(SocketImpl s) throws IOException { throw new SocketException("listening is not carried"); }

    @Override protected InputStream getInputStream() {
        return new InputStream() {
            @Override public int read() throws IOException {
                byte[] one = new byte[1];
                return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
            }

            @Override public int read(byte[] b, int off, int len) throws IOException {
                if (len == 0) return 0;
                if (id < 0) throw new SocketException("Socket closed");
                Object limit = options.get(SocketOptions.SO_TIMEOUT);
                int n = BridgeSocketImpl.read(id, b, off, len, limit instanceof Integer ? (Integer) limit : 0);
                if (n == TIMED_OUT) throw new SocketTimeoutException("Read timed out");
                return n <= 0 ? ENDED : n;
            }

            @Override public int available() { return id < 0 ? 0 : waiting(id); }
        };
    }

    @Override protected OutputStream getOutputStream() {
        return new OutputStream() {
            @Override public void write(int b) throws IOException { write(new byte[] { (byte) b }, 0, 1); }

            @Override public void write(byte[] b, int off, int len) throws IOException {
                if (id < 0) throw new SocketException("Socket closed");
                BridgeSocketImpl.write(id, b, off, len);
            }
        };
    }

    @Override protected int available() { return id < 0 ? 0 : waiting(id); }

    @Override protected void close() {
        if (id >= 0) shut(id);
        id = -1;
    }

    @Override protected void sendUrgentData(int data) {}

    @Override public void setOption(int optID, Object value) { options.put(optID, value); }

    @Override public Object getOption(int optID) {
        Object set = options.get(optID);
        if (set != null) return set;
        switch (optID) {
            case SocketOptions.SO_TIMEOUT: case SocketOptions.SO_LINGER: return 0;
            case SocketOptions.SO_SNDBUF: case SocketOptions.SO_RCVBUF: return 65536;
            case SocketOptions.TCP_NODELAY: case SocketOptions.SO_KEEPALIVE: case SocketOptions.SO_REUSEADDR: return Boolean.FALSE;
            default: return null;
        }
    }
}
