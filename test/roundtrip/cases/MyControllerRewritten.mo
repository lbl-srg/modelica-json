within FromModelica;
// FromModelica/MyController.mo as a CXF-to-CDL translator could write it:
// without the graphics, with the declarations, the connections and the
// annotation arguments in another order, with the connections in the other
// direction, with fully qualified class names and with other whitespace.
// It is equivalent to the original under both the 'behavior' and the
// 'fidelity' profiles of lib/cdlEquivalence.js, but not if graphics are compared.
block MyController "My controller"
  FromModelica.SubController subCon2 "Sub controller";
  FromModelica.SubController subCon1 "Sub controller"
    annotation (__cdl(generatePointlist=true));
  Buildings.Controls.OBC.CDL.Reals.Add add2 "Add two real inputs";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y "Real output"
    annotation (__cdl(trend(interval=60, enable=true), connection(hardwired=true)));
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u2 "Real input 2"
    annotation (__cdl(connection(hardwired=true), trend(interval=60, enable=true)));
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u1 "Real input 1"
    annotation (__cdl(connection(hardwired=true), trend(interval=60, enable=true)));
equation
  connect(subCon2.u, u2);
  connect(subCon1.u, u2);
  connect(y, add2.y);
  connect(add2.u2, u2);
  connect(add2.u1, u1);
  annotation (defaultComponentName="myCon",
    __cdl(controlledDevice="My Device", generatePointlist=true));
end MyController;
