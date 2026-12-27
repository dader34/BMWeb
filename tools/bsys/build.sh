#!/bin/bash
# Builds B-Sys's helper jars from an unpacked E-Sys install (needs a JDK 23 or newer).
#   tools/bsys/build.sh ESYS_APP_DIR OUT_DIR
# OUT_DIR gets: standin.jar (JavaFX and release-check stand-ins, the socket bridge)
# and patch.jar (some of E-Sys's interface classes and one of its engine's, rewritten as tools/bsys/patch/Patch.java says).
set -euo pipefail
APP="$1"; OUT="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT" "$WORK/classes" "$WORK/gui" "$WORK/patched"

javac --release 11 -cp "$APP/lib/esysCore.jar:$APP/lib/esysGen.jar:$APP/lib/PsdZ/psdz-core.jar:$APP/lib/PsdZ/psdz-api.jar:$APP/lib/3rd-party/log4j-api-2.17.2.jar:$APP/lib/3rd-party/log4j-core-2.17.2.jar" -d "$WORK/classes" $(find "$HERE/src" -name '*.java')
jar cf "$OUT/standin.jar" -C "$WORK/classes" .

# the classes are read as data and rewritten; nothing of E-Sys is run
(cd "$WORK/gui" && unzip -q "$APP/lib/esysGui.jar" 'com/bmw/esys/gui/control/EsysFrame.class' 'com/bmw/esys/gui/control/Framework.class' \
  'com/bmw/esys/gui/control/programframe/ToolbarController.class' \
  'com/bmw/esys/gui/control/EsysController.class' 'com/bmw/esys/gui/control/HelpController.class' \
  'com/bmw/esys/gui/control/SupportDialog$1.class' 'com/bmw/esys/gui/control/CreateReportDialog$1.class' \
  'com/bmw/esys/gui/extapp/ExternalAppsController.class' 'com/bmw/esys/gui/fileexp/view/LogisticDataView.class' \
  'com/bmw/esys/gui/logexp/LogView.class' 'com/bmw/esys/gui/control/programframe/actions/CreateReportAction.class' \
  'com/bmw/esys/gui/caf/Caf1TreeNode.class' \
  'com/bmw/esys/gui/pdx/controller/PDXDeleteDialogController.class' 'com/bmw/esys/gui/pdx/controller/PDXChargerController.class'
 unzip -q "$APP/lib/PsdZ/psdz-core.jar" 'com/bmw/psdz/tasks/base/scheduler/Scheduler.class')
java --enable-preview --source 23 "$HERE/patch/Patch.java" "$WORK/gui" "$WORK/patched" \
  "$APP/lib/esysGui.jar" "$APP/lib/esysCore.jar" "$APP/lib/esysGen.jar" "$APP/lib/PsdZ/psdz-core.jar" "$APP/lib/PsdZ/psdz-api.jar" "$OUT/standin.jar"
jar cf "$OUT/patch.jar" -C "$WORK/patched" .
ls -l "$OUT"
