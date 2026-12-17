package bmweb.esys;

import java.awt.Component;
import java.awt.Container;
import java.lang.reflect.Field;
import javax.swing.JComponent;
import javax.swing.JLabel;
import javax.swing.JRadioButton;
import javax.swing.JTextField;

/** Leaves the program's Open Connection window with one way to the car, the BMWeb gateway, set to the car it finds; no sign-in. */
final class Connection {
    private static final String WINDOW = "com.bmw.esys.gui.control.ConnectionDialog";
    private static final String LABEL = "BMWeb gateway:";
    /** The address the program offers until a car is found, and the port a car answers diagnosis on. */
    private static final String DEFAULT_CAR = "tcp://127.0.0.1:6801";
    private static final int CAR_PORT = 6801;
    /** How long the gateway looks for cars, ms. */
    private static final int SEARCH_MS = 400;
    /** The other connection types and their fields: bus, ICOM D-CAN, ICOM Ethernet, ICOM VCPI, by VIN. */
    private static final String[] OUT = {
        "jRadioButtonBus", "jComboBoxBus", "jComboBoxInterface", "jTextFieldEcuUrl",
        "jRadioButtonIcomCan", "jTextFieldIcomCan",
        "jRadioButtonIcomEthernet", "jTextFieldIcomEthernet",
        "jRadioButtonIcomVCPI", "jTextFieldIcomVCPI",
        "jRadioButtonB2V", "jComboBoxB2V", "jButtonRefreshVehicles", "jLabelNumberOfVehicles",
    };
    /** Labels of the hidden rows that are not fields of the panel. */
    private static final String[] LABELS_OUT = {"ECU-URL"};

    private Connection() {}

    /** Trims a window if it is the Open Connection window, once. */
    static void trim(Container window) {
        if (!window.getClass().getName().equals(WINDOW)) return;
        Object panel = field(window, "panelInterface");
        if (!(panel instanceof JComponent)) return;
        JComponent view = (JComponent) panel;
        if (view.getClientProperty(WINDOW) != null) return;
        view.putClientProperty(WINDOW, Boolean.TRUE);
        for (String name : OUT) {
            Object c = field(panel, name);
            if (c instanceof Component) ((Component) c).setVisible(false);
        }
        hideLabels(view);
        Object signIn = field(window, "panelAuthentication");
        if (signIn instanceof Component) ((Component) signIn).setVisible(false);
        Object gateway = field(panel, "jRadioButtonZGW");
        if (gateway instanceof JRadioButton) {
            JRadioButton b = (JRadioButton) gateway;
            b.setText(LABEL);
            if (!b.isSelected()) b.doClick();
        }
        Object address = field(panel, "jTextFieldZGW");
        if (address instanceof JTextField) fillCar((JTextField) address);
        window.validate();
        if (window instanceof java.awt.Window) ((java.awt.Window) window).pack();
    }

    /** Puts the car the gateway finds in the address field, unless the user typed one of their own. */
    private static void fillCar(JTextField address) {
        String before = address.getText().trim();
        if (!before.isEmpty() && !before.equals(DEFAULT_CAR)) return;
        String found = Cars.search(SEARCH_MS);
        String first = found == null || found.isEmpty() ? "" : found.split("\n")[0].split("\t")[0].trim();
        if (!first.isEmpty()) address.setText("tcp://" + first + ":" + CAR_PORT);
    }

    /** Hides the labels of the hidden rows, wherever they sit in the panel. */
    private static void hideLabels(Container in) {
        for (Component c : in.getComponents()) {
            if (c instanceof JLabel) {
                String text = String.valueOf(((JLabel) c).getText()).trim();
                for (String out : LABELS_OUT)
                    if (text.startsWith(out)) c.setVisible(false);
            } else if (c instanceof Container) {
                hideLabels((Container) c);
            }
        }
    }

    /** A field's value by name, from an object's class or one above it; null when another version of the program lacks it. */
    private static Object field(Object of, String name) {
        for (Class<?> c = of == null ? null : of.getClass(); c != null; c = c.getSuperclass()) {
            try {
                Field f = c.getDeclaredField(name);
                f.setAccessible(true);
                return f.get(of);
            } catch (ReflectiveOperationException e) {
                // not on this class: the one above is tried
            }
        }
        return null;
    }
}
