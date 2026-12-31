F=$(command -v firefox); firefox --version; readlink -f "$F"
run() { HOME=$1 timeout 9 "$F" --headless about:blank >/dev/null 2>&1; }
show() { echo "P $2"; (cd $1 && find . -name profiles.ini -o -name "*.default*" -maxdepth 5 -type d | sort; find . -name profiles.ini -exec grep -H Path= {} \;); }
a=$(mktemp -d); run $a; show $a "A1 fresh start"; mkdir -p $a/.mozilla/native-messaging-hosts; run $a; show $a "A2 after making ~/.mozilla/native-messaging-hosts only"
b=$(mktemp -d); mkdir -p $b/.mozilla/firefox; run $b; show $b "B with old ~/.mozilla/firefox"
c=$(mktemp -d); mkdir -p $c/.mozilla/native-messaging-hosts; run $c; show $c "C fresh, only ~/.mozilla/native-messaging-hosts"
d=$(mktemp -d); run $d; mkdir -p $d/.mozilla; HOME=$d timeout 9 strace -f -e trace=openat,access,stat,newfstatat,mkdir -o /tmp/st "$F" --headless about:blank >/dev/null 2>&1; echo "P D strace"; grep -oE '"[^"]*mozilla[^"]*"' /tmp/st | grep -iE "native|\.mozilla\"|extensions\"" | sort | uniq -c | head -20
strings -a "$(dirname $(readlink -f $F))/libxul.so" 2>/dev/null | grep -iE "native-messaging|MOZ_LEGACY|native_manifest" | sort -u | head
