package com.bmw.psdz.vehicle.connection.vehiclefinder;

import bmweb.esys.Cars;
import com.bmw.psdz.api.VehicleId;
import com.bmw.psdz.api.VehicleSessionId;
import com.bmw.psdz.vehicle.connection.bci.VehicleFinderBCI;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The engine's vehicle search, done by BMWeb's gateway program: a page
 * cannot send the search broadcast itself.
 */
public class VehicleFinder implements VehicleFinderBCI {
    private static VehicleFinder instance;
    private static final String DIAG_PREFIX = "DIAGADR";
    /** The port a found car is reached on. */
    private static final int CAR_PORT = 6801;

    private final Set<VehicleId> registered = Collections.synchronizedSet(new HashSet<>());
    private DatagramFactory hsfz;
    private DatagramFactory doip;

    private VehicleFinder() {}

    public static synchronized VehicleFinder getInstance() {
        if (instance == null) instance = new VehicleFinder();
        return instance;
    }

    @Override public void deregisterVehicle(VehicleSessionId session) { registered.remove(session); }

    @Override public VehicleSessionId registerVehicle(VehicleId id) {
        if (!(id instanceof VehicleIdImpl)) throw new IllegalArgumentException("unsupported implementation of VehicleId");
        registered.add(id);
        return (VehicleSessionId) id;
    }

    @Override public VehicleId[] requestAvailableVehicles(int timeoutMs, boolean smart) {
        List<VehicleId> found = new ArrayList<>();
        String answer = Cars.search(timeoutMs);
        for (String line : answer == null ? new String[0] : answer.split("\n")) {
            String[] car = line.split("\t");
            if (car.length < 3 || car[2].isEmpty()) continue;
            try {
                String diag = car[1].startsWith(DIAG_PREFIX) ? car[1] : DIAG_PREFIX + car[1];
                found.add(new VehicleIdImpl(car[2], diag, InetAddress.getByName(car[0]), CAR_PORT));
            } catch (Exception e) {
                // an answer that is not a car's is left out
            }
        }
        return found.toArray(new VehicleId[0]);
    }

    public Set<VehicleId> getRegisteredVehicles() { return registered; }

    @Override public void setDatagramFactoryHSFZ(DatagramFactory factory) { hsfz = factory; }

    public DatagramFactory getDatagramFactoryHSFZ() { return hsfz; }

    @Override public void setDatagramFactoryDOIP(DatagramFactory factory) { doip = factory; }

    public DatagramFactory getDatagramFactoryDOIP() { return doip; }
}
