package bmweb.esys;

/** The cars BMWeb's gateway program finds on the network. */
public final class Cars {
    private Cars() {}

    /** Searches for ms milliseconds; one car a line: address, diagnostic address, VIN, tab-separated. */
    public static native String search(int ms);
}
