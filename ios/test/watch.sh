#!/bin/bash
# Runs a command, prints what is using memory every 10 seconds, and stops everything before the machine locks up.
# Usage: watch.sh SECONDS command...
limit=$1; shift
"$@" & cmd=$!
start=$SECONDS
while kill -0 $cmd 2>/dev/null; do
  sleep 10
  free=$(memory_pressure -Q | awk '/percentage/{print $NF}' | tr -d %)
  echo "WATCH $((SECONDS - start))s free=${free}% swap=$(sysctl -n vm.swapusage | awk '{print $6}') load=$(sysctl -n vm.loadavg | awk '{print $2}') $(ps -Axo rss=,%cpu=,comm= | sort -rn | head -5 | awk '{n=split($3,a,"/"); printf "| %s %dMB %s%% ", a[n], $1/1024, $2}')"
  if [ "${free:-100}" -lt 8 ] || [ $((SECONDS - start)) -gt "$limit" ]; then
    echo "WATCH stopping: free=${free}%, $((SECONDS - start))s"
    kill -9 $cmd; xcrun simctl shutdown all & sleep 15; exit 1
  fi
done
wait $cmd
