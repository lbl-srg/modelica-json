within CdlCompliance;
block ExtendsCompositeBlock "Class"
  extends CdlCompliance.Baseline(k=2);
  Buildings.Controls.OBC.CDL.Reals.Abs abs "Absolute value of the inherited input";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput yAbs "Absolute value";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput yGai "Output of the inherited gain";
equation
  connect(u, abs.u) annotation (Line(points={{0,0},{1,1}}, color={0,0,127}));
  connect(abs.y, yAbs) annotation (Line(points={{0,0},{1,1}}, color={0,0,127}));
  connect(gai.y, yGai) annotation (Line(points={{0,0},{1,1}}, color={0,0,127}));
  annotation (defaultComponentName="c", Documentation(info="<html><p>x</p></html>"));
end ExtendsCompositeBlock;
