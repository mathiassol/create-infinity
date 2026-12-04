# Reads/writes this instance's icon in the Modrinth app's database (ModrinthApp\app.db).
# The app only looks at a pack's icon.png when an instance is first installed, so to make
# icon changes reach everyone we set it in the database ourselves.
# Uses winsqlite3.dll, which ships with Windows 10/11 - nothing to install.
# Every function here is best-effort: if anything is off (other launcher, schema change,
# not Windows) it quietly does nothing and the rest of the update carries on.

$script:ModrinthDir = Split-Path -Parent (Split-Path -Parent $Root)   # ...\ModrinthApp
$script:AppDbPath = Join-Path $script:ModrinthDir 'app.db'
$script:InstanceFolder = Split-Path -Leaf $Root

function Initialize-AppDb {
    if (-not (Test-Path -LiteralPath $script:AppDbPath)) { return $false }
    if (-not (Test-Path -LiteralPath (Join-Path $env:SystemRoot 'System32\winsqlite3.dll'))) { return $false }
    if (-not ('PackTools.AppDb' -as [type])) {
        Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace PackTools {
public static class AppDb {
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_open_v2(byte[] file, out IntPtr db, int flags, IntPtr vfs);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_close(IntPtr db);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_busy_timeout(IntPtr db, int ms);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_prepare_v2(IntPtr db, byte[] sql, int n, out IntPtr stmt, IntPtr tail);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_bind_text(IntPtr stmt, int i, byte[] v, int n, IntPtr destructor);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_step(IntPtr stmt);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern IntPtr sqlite3_column_text(IntPtr stmt, int i);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_column_bytes(IntPtr stmt, int i);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_finalize(IntPtr stmt);

    static byte[] Z(string s) { return Encoding.UTF8.GetBytes(s + "\0"); }

    // Runs one statement. Returns the first column of the first row (or null), throws on error.
    public static string Run(string dbPath, bool write, string sql, string[] args) {
        IntPtr db;
        int flags = write ? 0x2 : 0x1;   // READWRITE : READONLY
        if (sqlite3_open_v2(Z(dbPath), out db, flags, IntPtr.Zero) != 0) { sqlite3_close(db); throw new Exception("cannot open app.db"); }
        try {
            sqlite3_busy_timeout(db, 5000);
            IntPtr st;
            if (sqlite3_prepare_v2(db, Z(sql), -1, out st, IntPtr.Zero) != 0) throw new Exception("bad sql: " + sql);
            try {
                for (int i = 0; i < args.Length; i++) {
                    byte[] b = Encoding.UTF8.GetBytes(args[i]);
                    sqlite3_bind_text(st, i + 1, b, b.Length, new IntPtr(-1));   // SQLITE_TRANSIENT
                }
                int rc = sqlite3_step(st);
                if (rc == 100) {   // SQLITE_ROW
                    IntPtr p = sqlite3_column_text(st, 0);
                    if (p == IntPtr.Zero) return null;
                    int n = sqlite3_column_bytes(st, 0);
                    byte[] buf = new byte[n];
                    Marshal.Copy(p, buf, 0, n);
                    return Encoding.UTF8.GetString(buf);
                }
                if (rc != 101) throw new Exception("sqlite error " + rc);   // SQLITE_DONE
                return null;
            } finally { sqlite3_finalize(st); }
        } finally { sqlite3_close(db); }
    }
}
}
'@
    }
    return $true
}

# Full path of the icon the Modrinth app currently shows for this instance, or $null.
function Get-AppIconPath {
    try {
        if (-not (Initialize-AppDb)) { return $null }
        $p = [PackTools.AppDb]::Run($script:AppDbPath, $false, 'SELECT icon_path FROM instances WHERE path = ?', [string[]]@($script:InstanceFolder))
        if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    } catch { }
    return $null
}

# Makes the Modrinth app show $PngPath as this instance's icon. Returns $true on success.
function Set-AppIcon([string]$PngPath) {
    try {
        if (-not (Initialize-AppDb)) { return $false }
        $id = [PackTools.AppDb]::Run($script:AppDbPath, $false, 'SELECT id FROM instances WHERE path = ?', [string[]]@($script:InstanceFolder))
        if (-not $id) { return $false }
        # Same layout the app uses: caches\icons\<sha1>.png
        $sha = Get-FileSha $PngPath 'SHA1'
        $iconDir = Join-Path $script:ModrinthDir 'caches\icons'
        if (-not (Test-Path -LiteralPath $iconDir)) { New-Item -ItemType Directory -Force -Path $iconDir | Out-Null }
        $cached = Join-Path $iconDir "$sha.png"
        if (-not (Test-Path -LiteralPath $cached)) { Copy-Item -LiteralPath $PngPath -Destination $cached -Force }
        [void][PackTools.AppDb]::Run($script:AppDbPath, $true,
            'UPDATE instances SET icon_path = ?, modified = CAST(strftime(''%s'', ''now'') AS INTEGER) WHERE id = ?', [string[]]@($cached, $id))
        # Drop any icon-editor config so the app treats it as a pack icon.
        [void][PackTools.AppDb]::Run($script:AppDbPath, $true, 'DELETE FROM instance_icon_configs WHERE instance_id = ?', [string[]]@($id))
        return $true
    } catch {
        return $false
    }
}
