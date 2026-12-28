# Once a second: what the daemon waits for. Root, its own memory locked, so it goes on looking when the memory is full.
use Time::HiRes qw(sleep time); $|=1; my ($pid,$sec,$cg)=@ARGV; my $m=`uname -m`; syscall($m=~/x86/?151:230,3);
sub rd { my ($f)=@_; open(my $h,'<',$f) or return ''; local $/; my $t=<$h>; close $h; $t//'' }
my (%o,$t0); $t0=time; my $end=$t0+$sec; my $first=1;
while(time<$end){ my $s=time;
 my $st=rd("/proc/$pid/stat"); $st=~s/^.*\) //; my @f=split / /,$st; my ($state,$maj,$cpu)=($f[0],$f[9],$f[11]+$f[12]);
 my $io=rd("/proc/$pid/io"); my ($rb)=$io=~/read_bytes: (\d+)/; my $status=rd("/proc/$pid/status"); my ($anon)=$status=~/RssAnon:\s+(\d+)/; my ($file)=$status=~/RssFile:\s+(\d+)/;
 my $w=rd("/proc/$pid/wchan"); my $sk=rd("/proc/$pid/stack"); my @k=map{/\] ([a-z_0-9]+)/?$1:()} split /\n/,$sk; my $psi=rd('/proc/pressure/memory'); my ($full)=$psi=~/full avg10=([\d.]+)/; my $pio=rd('/proc/pressure/io'); my ($fio)=$pio=~/full avg10=([\d.]+)/;
 my $mi=rd('/proc/meminfo'); my ($av)=$mi=~/MemAvailable:\s+(\d+)/; my ($ca)=$mi=~/\nCached:\s+(\d+)/; my $ms=rd("$cg/memory.stat"); my ($rf)=$ms=~/workingset_refault_file (\d+)/; my $ev=rd("$cg/memory.pressure"); my ($cf)=$ev=~/full avg10=([\d.]+)/;
 printf "LOOK %3d s: %s, page reads from disk +%d, read +%d MB, cpu +%d, anon %d file %d MB, refault +%d, own stall %s%%, memory stall %s%%, disk stall %s%%, free %d cached %d MB, in %s\n",$s-$t0,$state,$maj-$o{maj},($rb-$o{rb})/1048576,$cpu-$o{cpu},$anon/1024,$file/1024,$rf-$o{rf},$cf,$full,$fio,$av/1024,$ca/1024,join('<',@k[0..($#k>4?4:$#k)]) unless $first;
 $first=0; %o=(maj=>$maj,rb=>$rb,cpu=>$cpu,rf=>$rf); sleep(1); }
