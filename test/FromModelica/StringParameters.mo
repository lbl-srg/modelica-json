within FromModelica;
block StringParameters
  "String values keep their quotes; a unit comes from a literal or from a parameter"
  parameter String quantityUnit = "W" "A string literal";
  parameter String unitAlias = quantityUnit "A reference to another String parameter";
  parameter String compoundUnit = "kg/s" "A literal that looks like a division";
  parameter String notABoolean = "true" "A literal that spells a Boolean";
  parameter Boolean isBoolean = true "A real Boolean";
  Buildings.Controls.OBC.CDL.Interfaces.RealInput uLit(unit="W")
    "Unit from a literal";
  Buildings.Controls.OBC.CDL.Interfaces.RealInput uRef(unit=quantityUnit)
    "Unit from a parameter reference";
  Buildings.Controls.OBC.CDL.Interfaces.BooleanInput uOk
    "Condition of the assertion";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y
    "Output";
  Buildings.Controls.OBC.CDL.Utilities.Assert assMes(
    final message="Amount 'triAmo' must not be \"zero\"")
    "Message in a class modification, with single and escaped double quotes";
equation
  connect(uLit, y);
  connect(uOk, assMes.u);
end StringParameters;
