import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassHierarchyResolver;
import java.lang.classfile.CodeBuilder;
import java.lang.classfile.CodeElement;
import java.lang.classfile.CodeTransform;
import java.lang.classfile.Label;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.classfile.instruction.ReturnInstruction;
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
 * Rewrites methods of the interface: the window title, the first notices,
 * the connect dialog (which first asks the page), the changes to the series
 * data (which say it is only read), the report's screenshot, the coding data
 * tree's texts (which get names from the page's helper),
 * and its calls that start programs on the computer (which go to the page's
 * helper); and the engine's task runner, which gets its thread pool from the
 * page's helper.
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
        guard(cf, in, out, "com/bmw/esys/gui/control/programframe/ToolbarController.class", "openDialogConnection", "Page", "gatewayPrompt");
        // the series data comes from the mirrors and is only read
        guard(cf, in, out, "com/bmw/esys/gui/pdx/controller/PDXDeleteDialogController.class", "doDelete", "Programs", "seriesDataChanged");
        guard(cf, in, out, "com/bmw/esys/gui/pdx/controller/PDXDeleteDialogController.class", "doDeleteAll", "Programs", "seriesDataChanged");
        first(cf, in, out, "com/bmw/esys/gui/pdx/controller/PDXChargerController.class", "preparePdxImport", "Programs", "seriesDataImport");
        pool(cf, in, out, "com/bmw/psdz/tasks/base/scheduler/Scheduler.class", "initialize");
        for (String file : PROGRAM_STARTS) programs(cf, in, out, file);
        named(cf, in, out, "com/bmw/esys/gui/caf/Caf1TreeNode.class");
        screenshot(cf, in, out, "com/bmw/esys/gui/control/programframe/actions/CreateReportAction.class");
    }

    /** The classes that start programs on the computer or open files and pages with them. */
    static final String[] PROGRAM_STARTS = {
        "com/bmw/esys/gui/control/EsysController.class", "com/bmw/esys/gui/control/HelpController.class",
        "com/bmw/esys/gui/control/SupportDialog$1.class", "com/bmw/esys/gui/control/CreateReportDialog$1.class",
        "com/bmw/esys/gui/extapp/ExternalAppsController.class", "com/bmw/esys/gui/fileexp/view/LogisticDataView.class",
        "com/bmw/esys/gui/logexp/LogView.class",
    };

    /** Calls that start programs, by owner and name, and the helper's method each goes to. */
    static final String[][] PROGRAM_CALLS = {
        {"java/lang/Runtime", "exec", "exec"}, {"java/lang/ProcessBuilder", "start", "start"},
        {"java/awt/Desktop", "open", "open"}, {"java/awt/Desktop", "browse", "browse"},
    };

    /** A class's calls that start programs go to the page's helper, with the object called as the first argument. */
    static void programs(ClassFile cf, Path in, Path out, String file) throws Exception {
        int[] found = { 0 };
        CodeTransform swap = (code, element) -> {
            if (element instanceof InvokeInstruction call && call.opcode() == java.lang.classfile.Opcode.INVOKEVIRTUAL) {
                for (String[] c : PROGRAM_CALLS) {
                    if (call.owner().asInternalName().equals(c[0]) && call.name().equalsString(c[1])) {
                        MethodTypeDesc type = call.typeSymbol().insertParameterTypes(0, ClassDesc.ofInternalName(c[0]));
                        code.invokestatic(ClassDesc.of("bmweb.esys.Programs"), c[2], type);
                        found[0]++;
                        return;
                    }
                }
            }
            code.with(element);
        };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))), ClassTransform.transformingMethodBodies(swap));
        if (found[0] == 0) throw new IllegalStateException("no program started in " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("redirected " + found[0] + " program starts in " + file);
    }

    /** The coding data tree's texts go through the page's helper, which names what the data does not: toString returns Names.label(this, text). */
    static void named(ClassFile cf, Path in, Path out, String file) throws Exception {
        int[] found = { 0 };
        CodeTransform swap = (code, element) -> {
            if (element instanceof ReturnInstruction) {
                found[0]++;
                code.aload(0).swap().invokestatic(ClassDesc.of("bmweb.esys.Names"), "label",
                    MethodTypeDesc.of(STRING, ClassDesc.of("javax.swing.tree.DefaultMutableTreeNode"), STRING));
            }
            code.with(element);
        };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))),
            ClassTransform.transformingMethodBodies(m -> m.methodName().equalsString("toString"), swap));
        if (found[0] == 0) throw new IllegalStateException("toString not found in " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("named " + file);
    }

    /** The report's screenshot is drawn from its window: takeScreenshot(folder) returns Programs.screenshot(frame, folder). */
    static void screenshot(ClassFile cf, Path in, Path out, String file) throws Exception {
        ClassDesc owner = ClassDesc.ofInternalName(file.replace(".class", ""));
        ClassDesc frame = ClassDesc.of("javax.swing.JFrame"), folder = ClassDesc.of("java.io.File");
        boolean[] found = { false };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))), (ClassTransform) (builder, element) -> {
            if (element instanceof MethodModel m && m.methodName().equalsString("takeScreenshot")) {
                found[0] = true;
                builder.withMethodBody(m.methodName(), m.methodType(), m.flags().flagsMask(), code -> code
                    .aload(0).getfield(owner, "frame", frame).aload(1)
                    .invokestatic(ClassDesc.of("bmweb.esys.Programs"), "screenshot", MethodTypeDesc.of(folder, frame, folder))
                    .areturn());
            } else {
                builder.with(element);
            }
        });
        if (!found[0]) throw new IllegalStateException("takeScreenshot not found in " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("rewrote " + file + " takeScreenshot");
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

    /** One method first calls a helper of bmweb.esys, which ends it by throwing when it is not to go on. */
    static void first(ClassFile cf, Path in, Path out, String file, String method, String helper, String call) throws Exception {
        boolean[] found = { false };
        CodeTransform prepend = new CodeTransform() {
            private boolean called;

            @Override public void accept(CodeBuilder code, CodeElement element) {
                if (!called) {
                    called = true;
                    code.invokestatic(ClassDesc.of("bmweb.esys." + helper), call, MethodTypeDesc.of(ConstantDescs.CD_void));
                }
                code.with(element);
            }
        };
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(in.resolve(file))),
            ClassTransform.transformingMethodBodies(m -> {
                boolean match = m.methodName().equalsString(method);
                found[0] |= match;
                return match;
            }, prepend));
        if (!found[0]) throw new IllegalStateException(method + " not found in " + file);
        Files.createDirectories(out.resolve(file).getParent());
        Files.write(out.resolve(file), made);
        System.out.println("prefixed " + file + " " + method);
    }

    /** One method first asks a helper of bmweb.esys whether to go on, and returns when the answer is no. */
    static void guard(ClassFile cf, Path in, Path out, String file, String method, String helper, String question) throws Exception {
        boolean[] found = { false };
        CodeTransform ask = new CodeTransform() {
            private boolean asked;

            @Override public void accept(CodeBuilder code, CodeElement element) {
                if (!asked) {
                    asked = true;
                    Label go = code.newLabel();
                    code.invokestatic(ClassDesc.of("bmweb.esys." + helper), question, MethodTypeDesc.of(ConstantDescs.CD_boolean))
                        .ifne(go)
                        .return_()
                        .labelBinding(go);
                }
                code.with(element);
            }
        };
        Path from = Files.exists(out.resolve(file)) ? out.resolve(file) : in.resolve(file);
        byte[] made = cf.transform(cf.parse(Files.readAllBytes(from)),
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
