package jakarta.xml.bind;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.Calendar;
import javax.xml.namespace.NamespaceContext;
import javax.xml.namespace.QName;

/**
 * The newer name of the XML type converter, for the series' job library,
 * which is built against it: every call goes to the older one E-Sys ships.
 */
public final class DatatypeConverter {
    private DatatypeConverter() {}

    public static String parseString(String s) { return javax.xml.bind.DatatypeConverter.parseString(s); }
    public static BigInteger parseInteger(String s) { return javax.xml.bind.DatatypeConverter.parseInteger(s); }
    public static int parseInt(String s) { return javax.xml.bind.DatatypeConverter.parseInt(s); }
    public static long parseLong(String s) { return javax.xml.bind.DatatypeConverter.parseLong(s); }
    public static short parseShort(String s) { return javax.xml.bind.DatatypeConverter.parseShort(s); }
    public static BigDecimal parseDecimal(String s) { return javax.xml.bind.DatatypeConverter.parseDecimal(s); }
    public static float parseFloat(String s) { return javax.xml.bind.DatatypeConverter.parseFloat(s); }
    public static double parseDouble(String s) { return javax.xml.bind.DatatypeConverter.parseDouble(s); }
    public static boolean parseBoolean(String s) { return javax.xml.bind.DatatypeConverter.parseBoolean(s); }
    public static byte parseByte(String s) { return javax.xml.bind.DatatypeConverter.parseByte(s); }
    public static QName parseQName(String s, NamespaceContext n) { return javax.xml.bind.DatatypeConverter.parseQName(s, n); }
    public static Calendar parseDateTime(String s) { return javax.xml.bind.DatatypeConverter.parseDateTime(s); }
    public static byte[] parseBase64Binary(String s) { return javax.xml.bind.DatatypeConverter.parseBase64Binary(s); }
    public static byte[] parseHexBinary(String s) { return javax.xml.bind.DatatypeConverter.parseHexBinary(s); }
    public static long parseUnsignedInt(String s) { return javax.xml.bind.DatatypeConverter.parseUnsignedInt(s); }
    public static int parseUnsignedShort(String s) { return javax.xml.bind.DatatypeConverter.parseUnsignedShort(s); }
    public static Calendar parseTime(String s) { return javax.xml.bind.DatatypeConverter.parseTime(s); }
    public static Calendar parseDate(String s) { return javax.xml.bind.DatatypeConverter.parseDate(s); }
    public static String parseAnySimpleType(String s) { return javax.xml.bind.DatatypeConverter.parseAnySimpleType(s); }

    public static String printString(String v) { return javax.xml.bind.DatatypeConverter.printString(v); }
    public static String printInteger(BigInteger v) { return javax.xml.bind.DatatypeConverter.printInteger(v); }
    public static String printInt(int v) { return javax.xml.bind.DatatypeConverter.printInt(v); }
    public static String printLong(long v) { return javax.xml.bind.DatatypeConverter.printLong(v); }
    public static String printShort(short v) { return javax.xml.bind.DatatypeConverter.printShort(v); }
    public static String printDecimal(BigDecimal v) { return javax.xml.bind.DatatypeConverter.printDecimal(v); }
    public static String printFloat(float v) { return javax.xml.bind.DatatypeConverter.printFloat(v); }
    public static String printDouble(double v) { return javax.xml.bind.DatatypeConverter.printDouble(v); }
    public static String printBoolean(boolean v) { return javax.xml.bind.DatatypeConverter.printBoolean(v); }
    public static String printByte(byte v) { return javax.xml.bind.DatatypeConverter.printByte(v); }
    public static String printQName(QName v, NamespaceContext n) { return javax.xml.bind.DatatypeConverter.printQName(v, n); }
    public static String printDateTime(Calendar v) { return javax.xml.bind.DatatypeConverter.printDateTime(v); }
    public static String printBase64Binary(byte[] v) { return javax.xml.bind.DatatypeConverter.printBase64Binary(v); }
    public static String printHexBinary(byte[] v) { return javax.xml.bind.DatatypeConverter.printHexBinary(v); }
    public static String printUnsignedInt(long v) { return javax.xml.bind.DatatypeConverter.printUnsignedInt(v); }
    public static String printUnsignedShort(int v) { return javax.xml.bind.DatatypeConverter.printUnsignedShort(v); }
    public static String printTime(Calendar v) { return javax.xml.bind.DatatypeConverter.printTime(v); }
    public static String printDate(Calendar v) { return javax.xml.bind.DatatypeConverter.printDate(v); }
    public static String printAnySimpleType(String v) { return javax.xml.bind.DatatypeConverter.printAnySimpleType(v); }
}
