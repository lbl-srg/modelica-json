within FromModelica;
block VectorInstanceConnect "Block that connects elements of a vectorized instance"
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u "Real input";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[2] "Real outputs";
  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter gai[2](final k={1,2}) "Gains";
equation
  connect(u, gai[1].u);
  connect(u, gai[2].u);
  connect(gai.y, y);
end VectorInstanceConnect;
