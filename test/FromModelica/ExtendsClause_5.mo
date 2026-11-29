within FromModelica;
block ExtendsClause_5 "Valid extends of a composite block"
  extends Buildings.Controls.OBC.Utilities.PIDWithInputGains(
    final yMin=0,
    final yMax=1);
  annotation (Documentation(info="<html><p>Test extends of composite block.</p></html>"));
end ExtendsClause_5;
