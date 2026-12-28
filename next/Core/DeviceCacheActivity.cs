namespace Nexus;

internal sealed partial class DeviceImport
{
    // A long-lived background subscription alone is not active I/O.
    internal bool CacheBusy(string account) => jobs.Values.Any(j=>j.Account==account && j.CacheBusy);

    sealed partial class Job
    {
        internal bool CacheBusy => Restoring || Holding || Sending!=null || phase is not ("online" or "waiting") ||
            LiveWake || LiveReady || PageReady || history!=null || replayPending || CheckingGap(gapMarker) ||
            Volatile.Read(ref readPending)>0 || direct is {ReceiptsReady:true} or {ArchiveWaiting:true} or {PacketsReady:true};
    }
}
