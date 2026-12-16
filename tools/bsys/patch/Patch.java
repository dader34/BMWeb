import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassHierarchyResolver;
import java.lang.classfile.CodeBuilder;
import java.lang.classfile.CodeElement;
import java.lang.classfile.CodeTransform;
import java.lang.classfile.Label;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.classfile.ClassTransform;
import java.lang.classfile.MethodModel;
import java.lang.constant.ClassDesc;
import java.lang.constant.ConstantDescs;
import java.lang.constant.MethodTypeDesc;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Rewrites three methods of the interface: the window title, the first
 * notices, and the connect dialog (which first asks the page); and the
 * engine's task runner, which gets its thread pool from the page's helper.
 * Patch IN-DIR OUT-DIR JAR...  (the jars are read to tell how E-Sys's classes relate; nothing is run)
 */
public class Patch {
    static final ClassDesc STRING = ConstantDescs.CD_String;

    public static void main(String[] args) throws Exception {
        Path in = Path.of(args[0]), out = Path.of(args[1]);
        rewrite(in, out, "com/bmw/esys/gui/control/EsysFrame.class", "getEsysTitle", true);
        rewrite(in, out, "com/bmw/esys/gui/control/Framework.class", "showCodingWarning", false);
        URL[] jars = new URL[args.length - 2];
        for (int i = 2; i < args.length; i++) jars[i - 2] = Path.of(args[i]).toUri().toURL();
        ClassHierarchyResolver known = ClassHierarchyResolver.ofResourceParsing(new URLClassLoader(jars, null))
            .orElse(ClassHierarchyResolver.defaultResolver());
        ClassFile cf = ClassFile.of(ClassFile.ClassHierarchyResolverOption.of(known));
        guard(cf, in, out, "com/bmw/esys/gui/control/programframe/ToolbarController.class", "openDialogConnection");
        pool(cf, in, out, "com/bmw/psdz/tasks/base/scheduler/Scheduler.class", "initialize");
    }

    /** One method takes its thread pool from the page's helper in place of Executors.newCachedThreadPool. */
    static void pool(ClassFile cf, Path in, Path out, String file, String method) throws Exception {
        ClassDesc pool = ClassDesc.of("java.util.concurrent.ExecutorService");
        boolean[] found = { false };
        CodeTransform swap = (code, element) -> {
            if (element instanceof InvokeInstruction call && call.name().equalsString("newCachedThreadPool")
                    && call.owner().asInternalName().equals("java/util/concurrent/Executors")) {
                found[0] = true;
                code.invokestatic(ClassDesc.of("bmweb.esys.Pools"), "shortLived", MethodTypeDesc.of(pool));
            } else {
                code.with(element);
            }
        };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))),
            ClassTransform.transformingMethodBodies(m -> m.methodName().equalsString(method), swap));
        if (!found[0]) throw new IllegalStateException("no thread pool made in " + method + " of " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("pooled " + file + " " + method);
    }

    /** One method first asks the page whether to go on, and returns when the answer is no. */
    static void guard(ClassFile cf, Path in, Path out, String file, String method) throws Exception {
        boolean[] found = { false };
        CodeTransform ask = new CodeTransform() {
            private boolean asked;

            @Override public void accept(CodeBuilder code, CodeElement element) {
                if (!asked) {
                    asked = true;
                    Label go = code.newLabel();
                    code.invokestatic(ClassDesc.of("bmweb.esys.Page"), "gatewayPrompt", MethodTypeDesc.of(ConstantDescs.CD_boolean))
                        .ifne(go)
                        .return_()
                        .labelBinding(go);
                }
                code.with(element);
            }
        };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))),
            ClassTransform.transformingMethodBodies(m -> {
                boolean match = m.methodName().equalsString(method);
                found[0] |= match;
                return match;
            }, ask));
        if (!found[0]) throw new IllegalStateException(method + " not found in " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("guarded " + file + " " + method);
    }

    /** One method gets a new body: the title "B-Sys <version>", or only the word to the page that the window is up. */
    static void rewrite(Path in, Path out, String file, String method, boolean title) throws Exception {
        ClassFile cf = ClassFile.of();
        boolean[] found = { false };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))), (ClassTransform) (builder, element) -> {
            if (element instanceof MethodModel m && m.methodName().equalsString(method)) {
                found[0] = true;
                builder.withMethodBody(m.methodName(), m.methodType(), m.flags().flagsMask(), code -> {
                    if (title) {
                        code.ldc("B-Sys ")
                            .invokestatic(ClassDesc.of("com.bmw.esys.Version"), "getNumber", MethodTypeDesc.of(STRING))
                            .invokevirtual(STRING, "concat", MethodTypeDesc.of(STRING, STRING))
                            .areturn();
                    } else {
                        code.invokestatic(ClassDesc.of("bmweb.esys.Start"), "windowShown", MethodTypeDesc.of(ConstantDescs.CD_void))
                            .return_();
                    }
                });
            } else {
                builder.with(element);
            }
        });
        if (!found[0]) throw new IllegalStateException(method + " not found in " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("rewrote " + file + " " + method);
    }
}
