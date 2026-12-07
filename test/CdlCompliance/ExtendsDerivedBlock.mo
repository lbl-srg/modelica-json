within CdlCompliance;
block ExtendsDerivedBlock "Class"
  extends CdlCompliance.ExtendsCompositeBlock;
  Buildings.Controls.OBC.CDL.Reals.Abs abs2 "Absolute value of the output of the inherited gain";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput yAbs2 "Absolute value";
equation
  connect(gai.y, abs2.u) annotation (Line(points={{0,0},{1,1}}, color={0,0,127}));
  connect(abs2.y, yAbs2) annotation (Line(points={{0,0},{1,1}}, color={0,0,127}));
  annotation (defaultComponentName="c", Documentation(info="<html><p>x</p></html>"));
end ExtendsDerivedBlock;
