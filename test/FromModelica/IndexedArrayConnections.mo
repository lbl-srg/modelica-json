within FromModelica;
block IndexedArrayConnections
  "Indexed array references in connect statements"
  Buildings.Controls.OBC.CDL.Reals.Sources.Constant con[2,3](each k=1)
    "Array of scalar sources";
  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter gai[2](each k=2)
    "Array of gains";
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[2]
    "Vector input whose elements feed elements of an instance array";
  Buildings.Controls.OBC.CDL.Interfaces.RealInput uDir[3]
    "Vector input connected by an indexed connector";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[3]
    "Vector output connected from an array slice";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput ySca
    "Scalar output connected from an element of a two-dimensional instance array";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput yGai[2]
    "Vector output connected from an instance array";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput yDir[3]
    "Vector output connected by an indexed connector";
equation
  connect(con[2,3].y, ySca);
  connect(con[1, :].y, y);
  connect(u[1], gai[1].u);
  connect(u[2], gai[2].u);
  connect(gai.y, yGai);
  connect(uDir[1], yDir[2]);
end IndexedArrayConnections;
