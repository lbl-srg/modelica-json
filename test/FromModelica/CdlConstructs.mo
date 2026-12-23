within FromModelica;
block CdlConstructs "CDL constructs not covered by other fixtures"
  parameter Integer n = 2 "Number of inputs";
  parameter String nam = "abc" "A string parameter";
  parameter Real VSet_flow[n] = fill(0.1, n) "Array by fill";
  parameter Real x(unbounded=true) = 1 "Unbounded";
  parameter Boolean big = n > 1 and div(n, 2) >= 1 "Relation and div";
  parameter Real s = sum(VSet_flow[i] for i in 1:n) + size(VSet_flow, 1) + floor(1.5) + mod(5, 3) "Functions";
  parameter Real anyOut(final unit="1", final min=0, final max=1) = 0.8 "In reference"
    annotation (Evaluate=true, __cdl(ValueInReference=false));
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[n] "Connector array"
    annotation (__cdl(InstanceInReference=false));
  Buildings.Controls.OBC.CDL.Interfaces.BooleanInput b if big "Removable Boolean input"
    annotation (__cdl(default=true));
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[n](
    final unit=fill("1", n),
    min=fill(0, n)) "Output array, with attributes by fill";
  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter mul[n](k={2, 3}) "Instance array";
equation
  connect(u, mul.u);
  annotation (Documentation(info="<html><p>Test CDL constructs.</p></html>"));
end CdlConstructs;
