d=$OUT/$(echo "$1"|tr '/.' '__'); mkdir -p $d; node app.js -l warn -i "$1" -o cxf -d $d -p >$d/log 2>&1 || echo "FAIL $1"
