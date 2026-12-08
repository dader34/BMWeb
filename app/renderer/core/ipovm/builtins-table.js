/**
 * @file The builtin table: every `call` name the VM answers.
 */

/**
 * Builtin name -> implementation; a missing name does nothing.
 * @type {Record<string, IpoBuiltin>}
 */
const BUILTINS = {
  setmenutitle: bSetTitle,
  settitle: bSetTitle,
  setitem: bSetitem,
  setmenu: bSetmenu,
  setscreen: bSetscreen,
  INPAapiJob: bJob,
  INP1apiJob: bJob,
  INPAapiFsMode: bFsmode,
  INPAapiCheckJobStatus: bCheckStatus,
  INPAapiResultText: bResult,
  INPAapiResultAnalog: bResult,
  INPAapiResultDigital: bResult,
  INPAapiResultInt: bResultInt,
  INP1apiResultText: bResult,
  INP1apiResultInt: bResultInt,
  ftextout: bTextout,
  textout: bTextout,
  text: bTextout,
  userboxftextout: bUserboxTextout,
  messagebox: bMessage,
  builtin_53: bMessage,
  exit: bExit,
  printscreen: bPrint,
  scriptchange: bScriptchange,
  callwin: bCallwin,
  analogout: bAnalogout,
  digitalout: bDigitalout,
  multianalogout: bMultiAnalogout,
  strlen: bStrlen,
  midstr: bMidstr,
  inttostring: bInttostring,
  inttolong: bIntwiden,
  bytetoint: bIntwiden,
  realtostring: bInttostring,
  // no-ops offline; a live run answers them elsewhere
  SetStructureMode: bNoop,
  CreateStructure: bNoop,
  StructureByte: bNoop,
  StructureString: bNoop,
  StructureInt: bNoop,
  StructureLong: bNoop,
  userboxopen: bUserboxOpen,
  userboxclose: bUserboxClose,
  viewopen: bViewopen,
  viewclose: bViewclose,
  setstate: bSetstate,
  start: bSetstate,
  select: bSelect,
  deselect: bDeselect,
  INPAapiInit: bNoop,
  INPAapiEnd: bNoop,
  INPAapiFsLesen: bNoop,
  INP1apiErrorText: bErrorText,
  INP1apiErrorCode: bErrorCode,
  INP1apiResultSets: bResultSets,
  getinputstate: bGetInputState,
  inputhex: bInput,
  inputdigital: bInputDigital,
  input2hex: bInput,
  builtin_47: bInput, // input2int (ACC: Kalenderwoche/Jahr)
  builtin_3f: bInput,
  builtin_40: bInput,
  input2text: bInput,
  input2hexnum: bInput,
  inputint: bInput,
  fileopen: bFileopen,
  fileclose: bFileclose,
  filewrite: bFilewrite,
  fileread: bFileread,
  hexdump: bHexdump,
  printfile: bPrintfile,
  setstatemachine: bNoop,
  StrArrayCreate: bStrArrayCreate,
  StrArrayDestroy: bNoop,
  StrArrayWrite: bStrArrayWrite,
  StrArrayRead: bStrArrayRead,
  StrArrayDelete: bNoop,
  INPAapiResultBinary: bResultBinary,
  GetBinaryDataString: bGetBinaryDataString,
  builtin_16: bToggleList, // togglelist
  builtin_12: bNoop, // control (0x12)
  // --- named by call shape ---
  stringtoreal: bStringtoreal,
  builtin_21: bStringtoint, // stringtoint
  builtin_22: bHexconvert, // hexconvert
  builtin_23: bStrcat, // strcat (destination first)
  builtin_26: bNumconvert, // inttoreal/realtoint family
  builtin_2a: bNumconvert,
  longtoreal: bNumconvert,
  formatnum: bInttostring,
  getdate: bGetdate,
  gettime: bGettime,
  builtin_15: bGetapistring, // getapistring(out s)
  INPAapiResultSets: bResultSets,
  INP1apiResultBinary: bResultBinary,
  builtin_74: bResult, // INP1apiResultReal(rc, val, KEY, set)
  builtin_14: bNoop, // stop
  // named in IPO_BUILTIN_CANON
  callstatemachine: bCallStatemachine,
  returnstatemachine: bReturnStatemachine,
  setjobstatus: bNoop,
  delay: bNoop, // a live run waits
  inputnum: bInput,
  inputtext: bInput,
  ftextclear: bFtextClear,
  clearrect: bClearRect,
  setitemrepeat: bNoop, // key auto-repeat
  // factory-line interfaces
  SPSInit: bUnavailable,
  SPSLeseVonSPS: bUnavailable,
  SPSSendeAnSPS: bUnavailable,
  ApiJobFsLesenFAB: bUnavailable,
  ApiResultFsLesenFAB: bUnavailable,
  ELDIOpenStartDialog: bUnavailable,
  // unidentified factory calls
  builtin_0e: bUnavailable,
  builtin_2d: bUnavailable,
  builtin_36: bUnavailable,
  builtin_3c: bUnavailable,
  builtin_3d: bUnavailable,
  builtin_70: bUnavailable,
  builtin_7d: bUnavailable,
  builtin_7e: bUnavailable,
  builtin_80: bUnavailable,
  builtin_81: bUnavailable,
  builtin_87: bUnavailable,
  builtin_93: bUnavailable,
  builtin_90: bStrArraySize,
  builtin_1a: bSetcolor, // setcolor
  setcolor: bSetcolor,
  builtin_51: bBlankscreen, // blankscreen
  blankscreen: bBlankscreen,
  settimer: bSettimer,
  testtimer: bTesttimer,
  builtin_09: bSettimer,
  builtin_0a: bTesttimer,
  // the app's own (home/bmweb.h)
  bmweb_pick: bBmwebPick,
  bmweb_status: bBmwebStatus,
  // recovery script (home/bmweb-recovery.h)
  bmweb_recovery: bBmwebRecovery,
  bmweb_recovery_read: bBmwebRecoveryRead,
  builtin_57: bUserboxClear, // userboxclear
  builtin_58: bUserboxSetcolor, // userboxsetcolor
  userboxsetcolor: bUserboxSetcolor,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { BUILTINS };
}
