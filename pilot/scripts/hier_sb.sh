#!/bin/bash
# hier_sb.sh NAME MINUTES CMD...  -> submit a Slurm job from this checkout (quicktest <= 15 min, else preemptable), wait, tail the log
# HWSEG_WORK: your scratch directory; the hierarchical scripts read banks from $HWSEG_WORK/{fable,hier} and logs go to $HWSEG_WORK/hier/logs.
: "${HWSEG_WORK:?set HWSEG_WORK to your scratch directory (logs go to \$HWSEG_WORK/hier/logs; banks are read from \$HWSEG_WORK/fable and hier)}"
L=$HWSEG_WORK/hier/logs; mkdir -p $L
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
name=$1; mins=$2; shift 2
part=mit_quicktest; [ "$mins" -gt 15 ] && part=mit_preemptable
env -i HOME=$HOME PATH=$PATH USER=$USER sbatch --wait -p $part -t $mins -c ${CPUS:-16} --mem ${MEM:-64G} -J hier-$name -o $L/$name.log --export=NONE \
  --wrap "cd $ROOT && export PYTHONPATH=$ROOT/src OMP_NUM_THREADS=${CPUS:-16} HWSEG_WORK=$HWSEG_WORK && $*" > $L/$name.sub 2>&1
echo "exit $? $(cat $L/$name.sub)"; tail -n ${TAILN:-60} $L/$name.log
