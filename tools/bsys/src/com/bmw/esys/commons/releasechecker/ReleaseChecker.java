package com.bmw.esys.commons.releasechecker;

import com.bmw.esys.Version;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/** E-Sys's release check without the notice that a build is more than half a year old. */
public final class ReleaseChecker {
    private ReleaseChecker() {}

    public static boolean isNonOfficialRelease() {
        String number = Version.getNumber();
        return number.contains("SNAPSHOT") || number.contains("RC");
    }

    public static boolean isGermanProhibited() {
        return Version.getNumber().contains("SNAPSHOT") && !Version.getAllowGerman();
    }

    public static boolean isReleaseExpired() {
        return isNonOfficialRelease() && LocalDate.now().isAfter(validUntil());
    }

    public static LocalDate validUntil() {
        LocalDate built = LocalDate.parse(Version.getDate(), DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss", Locale.getDefault()));
        return built.plusDays(Integer.parseInt(Version.getValidityOfNonOfficialReleaseInDays()));
    }

    public static boolean isNewVersionAvailable() { return false; }
}
