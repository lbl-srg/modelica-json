within FromModelica;
block ArrayElementConnections
  "Connections of single elements of arrays of blocks"
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[2] "Vector input";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[2] "Vector output";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput ySum "Sum of the elements";
  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter mul[2](k={2,3})
    "Array of gains";
  Buildings.Controls.OBC.CDL.Reals.MultiSum mulSum[1](each nin=2)
    "Array of blocks with a vector input";
equation
  // The elements of an array of blocks, one by one
  connect(u[1], mul[1].u);
  connect(u[2], mul[2].u);
  connect(mul[1].y, y[1]);
  connect(y[2], mul[2].y); // from the output to the block
  // An element of the input of an element of an array of blocks
  connect(mul[1].y, mulSum[1].u[1]);
  connect(mul[2].y, mulSum[1].u[2]);
  connect(mulSum[1].y, ySum);
end ArrayElementConnections;
