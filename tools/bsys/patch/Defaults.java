import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.lang.classfile.ClassBuilder;
import java.lang.classfile.ClassElement;
import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassModel;
import java.lang.classfile.ClassTransform;
import java.lang.classfile.Interfaces;
import java.lang.classfile.MethodModel;
import java.lang.classfile.TypeKind;
import java.lang.classfile.constantpool.ClassEntry;
import java.lang.constant.ClassDesc;
import java.lang.constant.MethodTypeDesc;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * Gives classes their own call to the interface default method Java selects
 * where another of their interfaces also declares that method. The browser's
 * Java runtime can pick the other declaration there (an abstract one hangs it).
 * Defaults IN.jar OUT.jar  (the jar is read and rewritten; nothing of it is run)
 */
public class Defaults {
    record Info(String name, String superName, List<String> interfaces, boolean isInterface, Map<String, Integer> methods) {}

    static final Map<String, Info> classes = new HashMap<>();
    static ZipFile jar;

    public static void main(String[] args) throws Exception {
        jar = new ZipFile(args[0]);
        ClassFile cf = ClassFile.of();
        Map<String, Map<String, String>> bridges = new HashMap<>();
        for (ZipEntry e : jar.stream().toList()) {
            String n = e.getName();
            if (!n.endsWith(".class") || n.startsWith("META-INF/")) continue;
            Info c = info(n.substring(0, n.length() - 6));
            if (c == null || c.isInterface()) continue;
            Map<String, String> need = new HashMap<>();
            for (String sig : interfaceMethods(c.name())) {
                String chosen = selected(c.name(), sig);
                // only the jar's own defaults: this Java's library is newer than the browser's
                if (chosen != null && jar.getEntry(chosen + ".class") != null && declaredElsewhere(c.name(), sig, chosen))
                    need.put(sig, chosen);
            }
            if (!need.isEmpty()) bridges.put(c.name(), need);
        }
        // a subclass keeps its own copy unless the nearest superclass with one calls the same default
        Map<String, Map<String, String>> own = new HashMap<>(), all = bridges;
        for (Map.Entry<String, Map<String, String>> b : all.entrySet()) {
            Map<String, String> need = new HashMap<>(b.getValue());
            need.entrySet().removeIf(m -> {
                for (Info s = info(b.getKey()); s != null && s.superName() != null; s = info(s.superName())) {
                    Map<String, String> above = all.get(s.superName());
                    if (above != null && above.containsKey(m.getKey())) return above.get(m.getKey()).equals(m.getValue());
                }
                return false;
            });
            if (!need.isEmpty()) own.put(b.getKey(), need);
        }
        bridges = own;
        int count = 0;
        try (ZipOutputStream out = new ZipOutputStream(Files.newOutputStream(Path.of(args[1])))) {
            for (ZipEntry e : jar.stream().toList()) {
                byte[] bytes = jar.getInputStream(e).readAllBytes();
                String n = e.getName();
                Map<String, String> need = n.endsWith(".class") ? bridges.get(n.substring(0, n.length() - 6)) : null;
                if (need != null) {
                    bytes = withBridges(cf, cf.parse(bytes), need);
                    count += need.size();
                }
                ZipEntry copy = new ZipEntry(n);
                copy.setTime(e.getTime());
                out.putNextEntry(copy);
                out.write(bytes);
                out.closeEntry();
            }
        }
        System.out.println(args[1] + ": " + count + " default method calls in " + bridges.size() + " classes");
    }

    /** A class's methods that call the chosen interface's default, the interface made a direct one. */
    static byte[] withBridges(ClassFile cf, ClassModel model, Map<String, String> need) {
        Set<String> direct = new LinkedHashSet<>();
        for (ClassEntry i : model.interfaces()) direct.add(i.asInternalName());
        direct.addAll(need.values());
        ClassDesc self = model.thisClass().asSymbol();
        return cf.transform(model, new ClassTransform() {
            @Override public void accept(ClassBuilder b, ClassElement el) {
                if (!(el instanceof Interfaces)) b.with(el);
            }

            @Override public void atEnd(ClassBuilder b) {
                b.withInterfaceSymbols(direct.stream().map(ClassDesc::ofInternalName).toList());
                for (Map.Entry<String, String> m : need.entrySet()) {
                    String sig = m.getKey();
                    String name = sig.substring(0, sig.indexOf('('));
                    MethodTypeDesc type = MethodTypeDesc.ofDescriptor(sig.substring(name.length()));
                    ClassDesc owner = ClassDesc.ofInternalName(m.getValue());
                    b.withMethodBody(name, type, ClassFile.ACC_PUBLIC | ClassFile.ACC_SYNTHETIC, code -> {
                        code.aload(0);
                        int slot = 1;
                        for (ClassDesc p : type.parameterList()) {
                            TypeKind k = TypeKind.from(p);
                            code.loadLocal(k, slot);
                            slot += k.slotSize();
                        }
                        code.invokespecial(owner, name, type, true);
                        code.return_(TypeKind.from(type.returnType()));
                    });
                }
            }
        });
    }

    /** The class, from the jar or from this Java's own classes, or null. */
    static Info info(String name) {
        if (classes.containsKey(name)) return classes.get(name);
        Info c = null;
        try {
            byte[] bytes = null;
            ZipEntry e = jar.getEntry(name + ".class");
            if (e != null) bytes = jar.getInputStream(e).readAllBytes();
            else try (InputStream in = ClassLoader.getSystemResourceAsStream(name + ".class")) {
                if (in != null) bytes = in.readAllBytes();
            }
            if (bytes != null) {
                ClassModel m = ClassFile.of().parse(bytes);
                Map<String, Integer> methods = new HashMap<>();
                for (MethodModel mm : m.methods())
                    methods.put(mm.methodName().stringValue() + mm.methodType().stringValue(), mm.flags().flagsMask());
                List<String> ifs = new ArrayList<>();
                for (ClassEntry i : m.interfaces()) ifs.add(i.asInternalName());
                c = new Info(name, m.superclass().map(ClassEntry::asInternalName).orElse(null), ifs,
                    (m.flags().flagsMask() & ClassFile.ACC_INTERFACE) != 0, methods);
            }
        } catch (Exception ignored) {
            // a class that cannot be read is left as it is
        }
        classes.put(name, c);
        return c;
    }

    /** Every interface above a class or interface, its superclasses' included. */
    static Set<String> allInterfaces(String name) {
        Set<String> out = new LinkedHashSet<>();
        for (Info c = info(name); c != null; c = c.superName() == null ? null : info(c.superName())) addInterfaces(c, out);
        return out;
    }

    static void addInterfaces(Info c, Set<String> out) {
        for (String i : c.interfaces()) {
            Info ic = info(i);
            if (ic != null && out.add(i)) addInterfaces(ic, out);
        }
    }

    static boolean callable(int flags) {
        return (flags & (ClassFile.ACC_STATIC | ClassFile.ACC_PRIVATE)) == 0;
    }

    /** The instance methods the class's interfaces declare. */
    static Set<String> interfaceMethods(String name) {
        Set<String> out = new LinkedHashSet<>();
        for (String i : allInterfaces(name))
            for (Map.Entry<String, Integer> m : info(i).methods().entrySet())
                if (callable(m.getValue()) && !m.getKey().startsWith("<")) out.add(m.getKey());
        return out;
    }

    /** The interface whose default a call selects, when no class above declares the method; else null. */
    static String selected(String name, String sig) {
        for (Info c = info(name); c != null; c = c.superName() == null ? null : info(c.superName())) {
            Integer f = c.methods().get(sig);
            if (f != null && callable(f) && (f & ClassFile.ACC_ABSTRACT) == 0) return null;
        }
        List<String> declaring = new ArrayList<>();
        for (String i : allInterfaces(name)) {
            Integer f = info(i).methods().get(sig);
            if (f != null && callable(f)) declaring.add(i);
        }
        List<String> chosen = new ArrayList<>();
        for (String i : declaring) {
            boolean shadowed = false;
            for (String other : declaring)
                if (!other.equals(i) && allInterfaces(other).contains(i)) shadowed = true;
            if (!shadowed && (info(i).methods().get(sig) & ClassFile.ACC_ABSTRACT) == 0) chosen.add(i);
        }
        return chosen.size() == 1 ? chosen.get(0) : null;
    }

    /** Whether another of the class's interfaces also declares the method, abstract or not. */
    static boolean declaredElsewhere(String name, String sig, String chosen) {
        for (String i : allInterfaces(name)) {
            Integer f = info(i).methods().get(sig);
            if (f != null && callable(f) && !i.equals(chosen)) return true;
        }
        return false;
    }
}
