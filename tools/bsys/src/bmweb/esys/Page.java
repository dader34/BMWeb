package bmweb.esys;

/** What the page does for the program: questions to the user, files to and from the computer. */
public final class Page {
    private Page() {}

    /** Says the gateway program must be running before a car is connected; answers whether to go on. */
    public static native boolean gatewayPrompt();

    /** Lets the user choose a file on the computer; its name, or null when none was chosen. */
    public static native String pickFile();

    /** The size in bytes of the file last chosen. */
    public static native int pickedSize();

    /** Copies the file last chosen into data. */
    public static native void pickedRead(byte[] data);

    /** Hands a file to the browser to download. */
    public static native void download(String name, byte[] data);

    /** Opens a web page in a new tab. */
    public static native void openTab(String url);

    /** Makes the page start the program again once it has closed. */
    public static native void restartOnExit();
}
