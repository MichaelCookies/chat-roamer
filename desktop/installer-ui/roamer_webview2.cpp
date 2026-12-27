#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <wchar.h>

#include <string>

#include "WebView2.h"

// ---------------------------------------------------------------------------
// NSIS x86 Unicode Plugin ABI
// ---------------------------------------------------------------------------
typedef struct _stack_t {
  struct _stack_t *next;
  wchar_t text[1];
} stack_t;

enum NSPIM {
  NSPIM_UNLOAD = 0,
  NSPIM_GUIUNLOAD = 1,
};

typedef UINT_PTR(__cdecl *NSISPLUGINCALLBACK)(enum NSPIM);

typedef struct {
  int autoclose;
  int all_user_var;
  int exec_error;
  int abort;
  int exec_reboot;
  int reboot_called;
  int XXX_cur_insttype;
  int plugin_api_version;
  int silent;
  int instdir_error;
  int rtl;
  int errlvl;
  int alter_reg_view;
  int status_update;
} exec_flags_t;

typedef struct {
  exec_flags_t *exec_flags;
  int(WINAPI *ExecuteCodeSegment)(int, HWND);
  void(WINAPI *ValidateFilename)(wchar_t *);
  int(WINAPI *RegisterPluginCallback)(HMODULE, NSISPLUGINCALLBACK);
} extra_parameters;

static HMODULE g_hModule = nullptr;
static bool g_callbackRegistered = false;
static bool g_comInitialized = false;

static std::wstring PopNsisString(stack_t **stacktop) {
  if (!stacktop || !*stacktop) return L"";
  stack_t *th = *stacktop;
  std::wstring out(th->text);
  *stacktop = th->next;
  GlobalFree(static_cast<HGLOBAL>(th));
  return out;
}

static void PushNsisString(stack_t **stacktop, int string_size, const std::wstring &val) {
  if (!stacktop || string_size <= 0) return;
  stack_t *th = static_cast<stack_t *>(
    GlobalAlloc(GPTR, sizeof(stack_t) + static_cast<SIZE_T>(string_size) * sizeof(wchar_t))
  );
  if (!th) return;
  wcsncpy_s(th->text, static_cast<size_t>(string_size), val.c_str(), _TRUNCATE);
  th->next = *stacktop;
  *stacktop = th;
}

template <typename T>
static void SafeRelease(T **pp) {
  if (pp && *pp) {
    (*pp)->Release();
    *pp = nullptr;
  }
}

// ---------------------------------------------------------------------------
// Minimal COM callback template (avoids WRL dependency)
// ---------------------------------------------------------------------------
template <typename MethodPtrT>
struct InvokeMethodTraits;

template <typename ClassT, typename A1, typename A2>
struct InvokeMethodTraits<HRESULT (STDMETHODCALLTYPE ClassT::*)(A1, A2)> {
  using Arg1 = A1;
  using Arg2 = A2;
};

template <typename InterfaceT, typename LambdaT>
class ComCallback final : public InterfaceT {
  using Traits = InvokeMethodTraits<decltype(&InterfaceT::Invoke)>;

 public:
  explicit ComCallback(LambdaT &&fn) : refCount_(1), fn_(static_cast<LambdaT &&>(fn)) {}

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppvObject) override {
    if (!ppvObject) return E_POINTER;
    if (riid == IID_IUnknown || riid == __uuidof(InterfaceT)) {
      *ppvObject = static_cast<InterfaceT *>(this);
      AddRef();
      return S_OK;
    }
    *ppvObject = nullptr;
    return E_NOINTERFACE;
  }

  ULONG STDMETHODCALLTYPE AddRef() override {
    return static_cast<ULONG>(InterlockedIncrement(&refCount_));
  }

  ULONG STDMETHODCALLTYPE Release() override {
    LONG next = InterlockedDecrement(&refCount_);
    if (next == 0) delete this;
    return static_cast<ULONG>(next);
  }

  HRESULT STDMETHODCALLTYPE Invoke(typename Traits::Arg1 a1, typename Traits::Arg2 a2) override {
    return fn_(a1, a2);
  }

 private:
  ~ComCallback() = default;
  volatile LONG refCount_;
  LambdaT fn_;
};

template <typename InterfaceT, typename LambdaT>
static InterfaceT *MakeCallback(LambdaT &&fn) {
  return new ComCallback<InterfaceT, LambdaT>(static_cast<LambdaT &&>(fn));
}

// ---------------------------------------------------------------------------
// Lightweight JSON string helpers
// ---------------------------------------------------------------------------
static std::wstring JsonEscape(const std::wstring &s) {
  std::wstring out;
  out.reserve(s.size() + 16);
  for (wchar_t ch : s) {
    switch (ch) {
      case L'\"': out += L"\\\""; break;
      case L'\\': out += L"\\\\"; break;
      case L'\b': out += L"\\b"; break;
      case L'\f': out += L"\\f"; break;
      case L'\n': out += L"\\n"; break;
      case L'\r': out += L"\\r"; break;
      case L'\t': out += L"\\t"; break;
      default:
        if (ch < 0x20) {
          wchar_t buf[8];
          swprintf_s(buf, L"\\u%04x", static_cast<unsigned>(ch));
          out += buf;
        } else {
          out += ch;
        }
        break;
    }
  }
  return out;
}

static std::wstring ExtractJsonStringField(const std::wstring &json, const wchar_t *key) {
  std::wstring pattern = L"\"";
  pattern += key;
  pattern += L"\"";
  size_t pos = json.find(pattern);
  if (pos == std::wstring::npos) return L"";
  pos += pattern.size();
  while (pos < json.size() && (json[pos] == L' ' || json[pos] == L'\t' || json[pos] == L'\r' || json[pos] == L'\n')) {
    ++pos;
  }
  if (pos >= json.size() || json[pos] != L':') return L"";
  ++pos;
  while (pos < json.size() && (json[pos] == L' ' || json[pos] == L'\t' || json[pos] == L'\r' || json[pos] == L'\n')) {
    ++pos;
  }
  if (pos >= json.size() || json[pos] != L'\"') return L"";
  ++pos;

  std::wstring out;
  while (pos < json.size()) {
    wchar_t c = json[pos++];
    if (c == L'\"') break;
    if (c == L'\\' && pos < json.size()) {
      wchar_t esc = json[pos++];
      switch (esc) {
        case L'\"': out += L'\"'; break;
        case L'\\': out += L'\\'; break;
        case L'/': out += L'/'; break;
        case L'b': out += L'\b'; break;
        case L'f': out += L'\f'; break;
        case L'n': out += L'\n'; break;
        case L'r': out += L'\r'; break;
        case L't': out += L'\t'; break;
        case L'u':
          if (pos + 4 <= json.size()) {
            wchar_t hexBuf[5] = {json[pos], json[pos + 1], json[pos + 2], json[pos + 3], 0};
            wchar_t *endPtr = nullptr;
            unsigned long code = wcstoul(hexBuf, &endPtr, 16);
            out += static_cast<wchar_t>(code);
            pos += 4;
          }
          break;
        default:
          out += esc;
          break;
      }
    } else {
      out += c;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// OS Theme, DPI, Windows 11 Build & Disk Space Utilities
// ---------------------------------------------------------------------------
static bool IsSystemDarkMode() {
  DWORD value = 1;
  DWORD size = sizeof(value);
  LSTATUS st = RegGetValueW(
    HKEY_CURRENT_USER,
    L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
    L"AppsUseLightTheme",
    RRF_RT_REG_DWORD,
    nullptr,
    &value,
    &size
  );
  return (st == ERROR_SUCCESS && value == 0);
}

static bool IsWindows11OrGreater() {
  typedef LONG(WINAPI * RtlGetVersionFn)(PRTL_OSVERSIONINFOW);
  HMODULE hNtdll = GetModuleHandleW(L"ntdll.dll");
  if (!hNtdll) return false;
  auto fn = reinterpret_cast<RtlGetVersionFn>(GetProcAddress(hNtdll, "RtlGetVersion"));
  if (!fn) return false;
  RTL_OSVERSIONINFOW osvi = {};
  osvi.dwOSVersionInfoSize = sizeof(osvi);
  if (fn(&osvi) != 0) return false;
  return osvi.dwMajorVersion > 10 || (osvi.dwMajorVersion == 10 && osvi.dwBuildNumber >= 22000);
}

static UINT GetWindowDpiSafe(HWND hwnd) {
  typedef UINT(WINAPI * GetDpiForWindowFn)(HWND);
  typedef UINT(WINAPI * GetDpiForSystemFn)();
  HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
  if (hUser32) {
    if (hwnd) {
      auto fnWin = reinterpret_cast<GetDpiForWindowFn>(GetProcAddress(hUser32, "GetDpiForWindow"));
      if (fnWin) {
        UINT d = fnWin(hwnd);
        if (d >= 96) return d;
      }
    }
    auto fnSys = reinterpret_cast<GetDpiForSystemFn>(GetProcAddress(hUser32, "GetDpiForSystem"));
    if (fnSys) {
      UINT d = fnSys();
      if (d >= 96) return d;
    }
  }
  HDC hdc = GetDC(nullptr);
  UINT dpi = 96;
  if (hdc) {
    int logPx = GetDeviceCaps(hdc, LOGPIXELSX);
    if (logPx >= 96) dpi = static_cast<UINT>(logPx);
    ReleaseDC(nullptr, hdc);
  }
  return dpi;
}

static bool ProbeDirectoryFreeBytes(const std::wstring &candidatePath, ULONGLONG *outFreeBytes) {
  if (outFreeBytes) *outFreeBytes = 0;
  if (candidatePath.size() < 3 || candidatePath[1] != L':' ||
      (candidatePath[2] != L'\\' && candidatePath[2] != L'/')) {
    return false;
  }
  wchar_t probe[MAX_PATH * 2] = {};
  wcsncpy_s(probe, candidatePath.c_str(), _TRUNCATE);
  for (wchar_t *p = probe; *p; ++p) {
    if (*p == L'/') *p = L'\\';
  }
  // Reject invalid filename characters after "X:\"
  if (wcspbrk(probe + 3, L"*?\"<>|") != nullptr) {
    return false;
  }

  while (probe[0] != L'\0') {
    DWORD attr = GetFileAttributesW(probe);
    if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)) {
      ULARGE_INTEGER avail = {};
      if (GetDiskFreeSpaceExW(probe, &avail, nullptr, nullptr)) {
        if (outFreeBytes) *outFreeBytes = avail.QuadPart;
        return true;
      }
      return false;
    }
    if (!PathRemoveFileSpecW(probe)) {
      break;
    }
  }
  return false;
}

static void DeleteDirectoryRecursive(const std::wstring &dirPath) {
  if (dirPath.empty()) return;
  DWORD attr = GetFileAttributesW(dirPath.c_str());
  if (attr == INVALID_FILE_ATTRIBUTES) return;

  std::wstring pattern = dirPath + L"\\*";
  WIN32_FIND_DATAW fd = {};
  HANDLE hFind = FindFirstFileW(pattern.c_str(), &fd);
  if (hFind != INVALID_HANDLE_VALUE) {
    do {
      if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
      std::wstring child = dirPath + L"\\" + fd.cFileName;
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
        DeleteDirectoryRecursive(child);
      } else {
        SetFileAttributesW(child.c_str(), FILE_ATTRIBUTE_NORMAL);
        DeleteFileW(child.c_str());
      }
    } while (FindNextFileW(hFind, &fd));
    FindClose(hFind);
  }
  RemoveDirectoryW(dirPath.c_str());
}

// ---------------------------------------------------------------------------
// Global Frameless WebView2 Window State
// ---------------------------------------------------------------------------
static const UINT_PTR TIMER_POLL_PROGRESS = 0x524D01;
static const UINT_PTR TIMER_INIT_WATCHDOG = 0x524D02;
static const UINT_PTR TIMER_E2E_AUTO_FLOW = 0x524D03;
static const UINT WM_ROAMER_BEGIN_DRAG = WM_APP + 0x41;
static const int LOGICAL_WIN_WIDTH = 612;
static const int LOGICAL_WIN_HEIGHT = 380;

static bool IsEnvFlagEnabled(const wchar_t *name) {
  wchar_t buf[16] = {};
  DWORD n = GetEnvironmentVariableW(name, buf, ARRAYSIZE(buf));
  return n > 0 && wcscmp(buf, L"1") == 0;
}

static std::wstring ReadEnvString(const wchar_t *name) {
  wchar_t buf[MAX_PATH * 2] = {};
  DWORD n = GetEnvironmentVariableW(name, buf, ARRAYSIZE(buf));
  if (n == 0 || n >= ARRAYSIZE(buf)) return L"";
  return std::wstring(buf, n);
}

static bool IsHeadlessTestMode() {
  return IsEnvFlagEnabled(L"ROAMER_E2E_HEADLESS") ||
         IsEnvFlagEnabled(L"ROAMER_E2E_AUTO_FLOW") ||
         !ReadEnvString(L"ROAMER_E2E_STEP1_ACTION").empty();
}

static void AppendE2eStateLog(const std::wstring &jsonLine) {
  std::wstring logPath = ReadEnvString(L"ROAMER_E2E_STATE_LOG");
  if (logPath.empty()) return;
  HANDLE hFile = CreateFileW(
    logPath.c_str(),
    FILE_APPEND_DATA,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    nullptr,
    OPEN_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    nullptr
  );
  if (hFile == INVALID_HANDLE_VALUE) return;
  int utf8Len = WideCharToMultiByte(
    CP_UTF8,
    0,
    jsonLine.c_str(),
    static_cast<int>(jsonLine.size()),
    nullptr,
    0,
    nullptr,
    nullptr
  );
  if (utf8Len > 0) {
    std::string out(static_cast<size_t>(utf8Len) + 1, '\n');
    WideCharToMultiByte(
      CP_UTF8,
      0,
      jsonLine.c_str(),
      static_cast<int>(jsonLine.size()),
      &out[0],
      utf8Len,
      nullptr,
      nullptr
    );
    DWORD written = 0;
    WriteFile(hFile, out.data(), static_cast<DWORD>(out.size()), &written, nullptr);
  }
  CloseHandle(hFile);
}

static void SweepStaleWebView2TempDirs(const wchar_t *tempBase) {
  if (!tempBase || !tempBase[0]) return;
  DWORD selfPid = GetCurrentProcessId();
  std::wstring base(tempBase);
  std::wstring pattern = base + L"roamer-wv2-*";
  WIN32_FIND_DATAW fd = {};
  HANDLE hFind = FindFirstFileW(pattern.c_str(), &fd);
  if (hFind == INVALID_HANDLE_VALUE) return;
  do {
    if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
    if (wcsncmp(fd.cFileName, L"roamer-wv2-", 11) != 0) continue;
    wchar_t *endPtr = nullptr;
    unsigned long pid = wcstoul(fd.cFileName + 11, &endPtr, 10);
    if (pid == 0 || pid == selfPid || (endPtr && *endPtr != L'\0')) continue;
    bool alive = false;
    HANDLE hProc = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(pid));
    if (hProc) {
      alive = (WaitForSingleObject(hProc, 0) == WAIT_TIMEOUT);
      CloseHandle(hProc);
    } else if (GetLastError() == ERROR_ACCESS_DENIED) {
      alive = true;
    }
    if (!alive) {
      DeleteDirectoryRecursive(base + fd.cFileName);
    }
  } while (FindNextFileW(hFind, &fd));
  FindClose(hFind);
}

static bool ReadUtf8FileBytes(const std::wstring &filePath, std::string *outBytes) {
  if (!outBytes) return false;
  outBytes->clear();
  HANDLE hFile = CreateFileW(
    filePath.c_str(),
    GENERIC_READ,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    nullptr,
    OPEN_EXISTING,
    FILE_ATTRIBUTE_NORMAL,
    nullptr
  );
  if (hFile == INVALID_HANDLE_VALUE) return false;

  LARGE_INTEGER liSize = {};
  if (!GetFileSizeEx(hFile, &liSize) || liSize.QuadPart <= 0 || liSize.QuadPart > 16LL * 1024LL * 1024LL) {
    CloseHandle(hFile);
    return false;
  }

  const DWORD totalBytes = static_cast<DWORD>(liSize.QuadPart);
  outBytes->resize(totalBytes);
  DWORD offset = 0;
  while (offset < totalBytes) {
    DWORD chunk = 0;
    if (!ReadFile(hFile, &(*outBytes)[offset], totalBytes - offset, &chunk, nullptr) || chunk == 0) {
      CloseHandle(hFile);
      outBytes->clear();
      return false;
    }
    offset += chunk;
  }
  CloseHandle(hFile);
  return true;
}

struct WizardSessionState {
  HWND hwnd = nullptr;
  HWND hwndParent = nullptr;
  HBRUSH bgBrush = nullptr;
  bool isDark = false;
  std::wstring udfDir;
  std::string htmlBytes;

  ICoreWebView2Environment *env = nullptr;
  ICoreWebView2Controller *controller = nullptr;
  ICoreWebView2 *webview = nullptr;

  // Initial config passed from NSIS
  std::wstring mode;
  std::wstring htmlPath;
  std::wstring scope;
  std::wstring instDir;
  std::wstring defaultMachineDir;
  std::wstring defaultUserDir;
  std::wstring defaultLeafName;
  ULONGLONG requiredBytes = 288ULL * 1024ULL * 1024ULL;
  bool isAdmin = false;
  bool hasPerMachine = false;
  bool hasPerUser = false;
  bool toggleState = true;
  int initialStep = 1;

  // Modal loop control
  exec_flags_t *execFlags = nullptr;
  bool headlessTest = false;
  bool webviewReady = false;
  bool windowShown = false;
  bool modalDone = false;
  std::wstring modalResult;
  int lastReportedPct = -1;
  int nextReadyTicks = 0;
  bool autoAdvanceSent = false;
  bool e2eAutoFlow = false;
  int e2eAutoTicks = 0;
  int setupPassCount = 0;
};

static WizardSessionState g_state;

static void EnsureComInitialized() {
  if (!g_comInitialized) {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (SUCCEEDED(hr)) {
      g_comInitialized = true;
    }
  }
}

static void PostJsonToWebView(const std::wstring &json) {
  if (g_state.webview) {
    g_state.webview->PostWebMessageAsJson(json.c_str());
  }
}

static void SyncWebViewBounds() {
  if (!g_state.hwnd || !g_state.controller) return;
  RECT rc = {};
  GetClientRect(g_state.hwnd, &rc);
  g_state.controller->put_Bounds(rc);
}

static void RevealWizardWindow() {
  if (!g_state.hwnd || g_state.windowShown) return;
  g_state.windowShown = true;
  KillTimer(g_state.hwnd, TIMER_INIT_WATCHDOG);
  if (g_state.headlessTest) {
    // Headless E2E mode: keep window offscreen without activation so automated tests never steal user focus
    ShowWindow(g_state.hwnd, SW_SHOWNOACTIVATE);
  } else {
    ShowWindow(g_state.hwnd, SW_SHOWNORMAL);
    SetForegroundWindow(g_state.hwnd);
  }
  if (g_state.controller) {
    g_state.controller->put_IsVisible(TRUE);
  }
}

static void DestroyInstallerWindow() {
  if (g_state.hwnd) {
    KillTimer(g_state.hwnd, TIMER_POLL_PROGRESS);
    KillTimer(g_state.hwnd, TIMER_INIT_WATCHDOG);
    KillTimer(g_state.hwnd, TIMER_E2E_AUTO_FLOW);
    ReleaseCapture();
    ShowWindow(g_state.hwnd, SW_HIDE);
  }
  if (g_state.controller) {
    g_state.controller->Close();
  }
  SafeRelease(&g_state.webview);
  SafeRelease(&g_state.controller);
  SafeRelease(&g_state.env);

  if (g_state.hwnd) {
    DestroyWindow(g_state.hwnd);
    g_state.hwnd = nullptr;
  }
  if (g_state.bgBrush) {
    DeleteObject(g_state.bgBrush);
    g_state.bgBrush = nullptr;
  }
  g_state.htmlBytes.clear();
  g_state.webviewReady = false;
  g_state.windowShown = false;
  g_state.lastReportedPct = -1;
  g_state.nextReadyTicks = 0;
  g_state.autoAdvanceSent = false;
  g_state.e2eAutoTicks = 0;
  g_state.setupPassCount = 0;

  if (!g_state.udfDir.empty()) {
    for (int i = 0; i < 3; ++i) {
      DeleteDirectoryRecursive(g_state.udfDir);
      if (GetFileAttributesW(g_state.udfDir.c_str()) == INVALID_FILE_ATTRIBUTES) {
        break;
      }
      Sleep(15);
    }
    g_state.udfDir.clear();
  }
}

static void PollNsisInstFilesProgress() {
  if (!g_state.hwndParent || !g_state.webviewReady) return;
  HWND hChildDlg = FindWindowExW(g_state.hwndParent, nullptr, L"#32770", nullptr);
  while (hChildDlg) {
    HWND hProg = GetDlgItem(hChildDlg, 1004);
    if (!hProg) {
      hProg = FindWindowExW(hChildDlg, nullptr, PROGRESS_CLASSW, nullptr);
    }
    if (hProg) {
      PBRANGE range = {};
      SendMessageW(hProg, PBM_GETRANGE, FALSE, reinterpret_cast<LPARAM>(&range));
      LRESULT pos = SendMessageW(hProg, PBM_GETPOS, 0, 0);
      int span = range.iHigh - range.iLow;
      if (span > 0) {
        int pct = static_cast<int>(((pos - range.iLow) * 99LL) / span);
        if (pct < 2) pct = 2;
        if (pct > 99) pct = 99;
        if (pct > g_state.lastReportedPct) {
          g_state.lastReportedPct = pct;
          wchar_t msg[96];
          swprintf_s(msg, L"{\"type\":\"progress\",\"percent\":%d}", pct);
          PostJsonToWebView(msg);
        }
      }
      break;
    }
    hChildDlg = FindWindowExW(g_state.hwndParent, hChildDlg, L"#32770", nullptr);
  }

  // Belt-and-suspenders guard: if NSIS completed all sections without error and enabled IDOK (button 1)
  // on the cloaked #32770 parent instead of auto-advancing, synthesize IDOK once after ~240ms.
  if (!g_state.autoAdvanceSent) {
    const bool hasExecAbort =
      g_state.execFlags && (g_state.execFlags->exec_error != 0 || g_state.execFlags->abort != 0);
    HWND hNextBtn = GetDlgItem(g_state.hwndParent, 1);
    if (!hasExecAbort && hNextBtn && IsWindowEnabled(hNextBtn)) {
      g_state.nextReadyTicks += 1;
      if (g_state.nextReadyTicks >= 6) {
        g_state.autoAdvanceSent = true;
        PostMessageW(
          g_state.hwndParent,
          WM_COMMAND,
          MAKEWPARAM(1, BN_CLICKED),
          reinterpret_cast<LPARAM>(hNextBtn)
        );
      }
    } else {
      g_state.nextReadyTicks = 0;
    }
  }
}

static void HandleBrowseFolder(const std::wstring &currentDir) {
  IFileOpenDialog *pfd = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&pfd));
  if (FAILED(hr) || !pfd) return;

  DWORD opts = 0;
  if (SUCCEEDED(pfd->GetOptions(&opts))) {
    pfd->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
  }
  pfd->SetTitle(L"选择安装目标文件夹");

  // Seed initial folder to closest existing ancestor
  wchar_t seed[MAX_PATH * 2] = {};
  wcsncpy_s(seed, currentDir.c_str(), _TRUNCATE);
  while (seed[0] != L'\0') {
    DWORD attr = GetFileAttributesW(seed);
    if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)) {
      IShellItem *psiFolder = nullptr;
      if (SUCCEEDED(SHCreateItemFromParsingName(seed, nullptr, IID_PPV_ARGS(&psiFolder))) && psiFolder) {
        pfd->SetFolder(psiFolder);
        psiFolder->Release();
      }
      break;
    }
    if (!PathRemoveFileSpecW(seed)) break;
  }

  if (SUCCEEDED(pfd->Show(g_state.hwnd))) {
    IShellItem *psiResult = nullptr;
    if (SUCCEEDED(pfd->GetResult(&psiResult)) && psiResult) {
      PWSTR pszPath = nullptr;
      if (SUCCEEDED(psiResult->GetDisplayName(SIGDN_FILESYSPATH, &pszPath)) && pszPath) {
        std::wstring picked(pszPath);
        CoTaskMemFree(pszPath);
        while (picked.size() > 3 && (picked.back() == L'\\' || picked.back() == L'/')) {
          picked.pop_back();
        }
        if (!g_state.defaultLeafName.empty()) {
          const wchar_t *baseName = PathFindFileNameW(picked.c_str());
          if (!baseName || _wcsicmp(baseName, g_state.defaultLeafName.c_str()) != 0) {
            if (picked.back() != L'\\') picked += L'\\';
            picked += g_state.defaultLeafName;
          }
        }
        g_state.instDir = picked;
        ULONGLONG freeBytes = 0;
        bool valid = ProbeDirectoryFreeBytes(picked, &freeBytes);
        std::wstring resp = L"{\"type\":\"dirChecked\",\"fromBrowse\":true,\"instDir\":\"";
        resp += JsonEscape(picked);
        resp += L"\",\"dirValid\":";
        resp += (valid ? L"true" : L"false");
        resp += L",\"freeBytes\":";
        resp += std::to_wstring(freeBytes);
        resp += L"}";
        PostJsonToWebView(resp);
      }
      psiResult->Release();
    }
  }
  pfd->Release();
}

static void SendInitPayload() {
  ULONGLONG freeBytes = 0;
  bool valid = ProbeDirectoryFreeBytes(g_state.instDir, &freeBytes);
  std::wstring json = L"{\"type\":\"init\",\"scope\":\"";
  json += (g_state.scope == L"user" ? L"user" : L"all");
  json += L"\",\"instDir\":\"";
  json += JsonEscape(g_state.instDir);
  json += L"\",\"defaultMachineDir\":\"";
  json += JsonEscape(g_state.defaultMachineDir);
  json += L"\",\"defaultUserDir\":\"";
  json += JsonEscape(g_state.defaultUserDir);
  json += L"\",\"hasPerMachine\":";
  json += (g_state.hasPerMachine ? L"true" : L"false");
  json += L",\"hasPerUser\":";
  json += (g_state.hasPerUser ? L"true" : L"false");
  json += L",\"toggle\":";
  json += (g_state.toggleState ? L"true" : L"false");
  json += L",\"requiredBytes\":";
  json += std::to_wstring(g_state.requiredBytes);
  json += L",\"freeBytes\":";
  json += std::to_wstring(freeBytes);
  json += L",\"dirValid\":";
  json += (valid ? L"true" : L"false");
  json += L",\"initialStep\":";
  json += std::to_wstring(g_state.initialStep);
  json += L",\"percent\":";
  json += std::to_wstring(g_state.initialStep == 2 ? 4 : (g_state.initialStep == 3 ? 100 : 0));
  json += L"}";
  AppendE2eStateLog(json);
  PostJsonToWebView(json);
}

static std::wstring BuildE2eStep1Script() {
  std::wstring action = ReadEnvString(L"ROAMER_E2E_STEP1_ACTION");
  if (action.empty()) action = L"start_user";
  std::wstring targetDir = ReadEnvString(L"ROAMER_E2E_TARGET_DIR");
  bool clickToggle = IsEnvFlagEnabled(L"ROAMER_E2E_CLICK_TOGGLE");

  std::wstring js = L"(function(){";
  js += L"var s1=document.getElementById('stage-step-1');if(!s1||s1.classList.contains('hidden'))return;";
  js += L"var pass=" + std::to_wstring(g_state.setupPassCount > 0 ? g_state.setupPassCount : 1) + L";";
  js += L"if(window.__e2eDonePass===pass)return;";
  js += L"var action=\"" + JsonEscape(action) + L"\";";
  js += L"var targetDir=\"" + JsonEscape(targetDir) + L"\";";
  js += L"var clickToggle=" + std::wstring(clickToggle ? L"true" : L"false") + L";";
  js += L"var post=function(p){window.chrome.webview.postMessage(JSON.stringify(p));};";

  js += L"if(action==='probe_invalid_dirs'){";
  js += L"if(window.__e2eRunningProbe)return;window.__e2eRunningProbe=true;";
  js += L"var inp=document.getElementById('dir-input'),btn=document.getElementById('btn-start'),sp=document.getElementById('space-readout');";
  js += L"inp.value='C:\\\\roamer*illegal?dir';inp.dispatchEvent(new Event('input',{bubbles:true}));";
  js += L"setTimeout(function(){";
  js += L"var d1=Boolean(btn&&btn.disabled),c1=Boolean(sp&&sp.classList.contains('space-error')),t1=sp?sp.textContent:'';";
  js += L"inp.value='?:\\\\no_such_drive_roamer';inp.dispatchEvent(new Event('input',{bubbles:true}));";
  js += L"setTimeout(function(){";
  js += L"var d2=Boolean(btn&&btn.disabled);";
  js += L"post({type:'e2eProbeReport',probe:'invalid_dirs',badCharDisabled:d1,badCharHasErrClass:c1,badCharErr:t1,badDriveDisabled:d2});";
  js += L"window.__e2eDonePass=pass;document.getElementById('btn-cancel').click();";
  js += L"},220);},220);return;}";

  js += L"if(action==='probe_insufficient_space'){";
  js += L"var btn2=document.getElementById('btn-start'),sp2=document.getElementById('space-readout');";
  js += L"post({type:'e2eProbeReport',probe:'insufficient_space',btnDisabled:Boolean(btn2&&btn2.disabled),hasErrClass:Boolean(sp2&&sp2.classList.contains('space-error')),readoutText:sp2?sp2.textContent:''});";
  js += L"window.__e2eDonePass=pass;document.getElementById('btn-cancel').click();return;}";

  js += L"if((action==='uac_cancel_then_user'||action==='uac_cancel_then_quit')&&pass===1){";
  js += L"var cAll=document.getElementById('card-scope-all');if(cAll)cAll.click();";
  js += L"var b1=document.getElementById('btn-start');";
  js += L"if(b1&&!b1.disabled){window.__e2eDonePass=pass;post({type:'e2eProbeReport',probe:'uac_pass1_start_all'});b1.click();}return;}";
  js += L"if(action==='uac_cancel_then_quit'&&pass>=2){";
  js += L"window.__e2eDonePass=pass;post({type:'e2eProbeReport',probe:'uac_pass2_quit'});document.getElementById('btn-cancel').click();return;}";

  js += L"if(window.__e2ePreparingPass!==pass){window.__e2ePreparingPass=pass;";
  js += L"var cUser=document.getElementById('card-scope-user');if(cUser)cUser.click();";
  js += L"if(clickToggle){var sw=document.getElementById('sw-toggle');if(sw)sw.click();}";
  js += L"var dirInp=document.getElementById('dir-input');";
  js += L"if(targetDir&&dirInp){dirInp.value=targetDir;dirInp.dispatchEvent(new Event('input',{bubbles:true}));window.__e2eWaitUntil=Date.now()+200;}else{window.__e2eWaitUntil=0;}";
  js += L"if(action==='drag_during_step2'&&!window.__e2eDragTimer){";
  js += L"window.__e2eDragTimer=setInterval(function(){var s2=document.getElementById('stage-step-2');if(s2&&!s2.classList.contains('hidden'))post({type:'dragWindow'});},25);}}";
  js += L"if(window.__e2eWaitUntil&&Date.now()<window.__e2eWaitUntil)return;";
  js += L"var sb=document.getElementById('btn-start');";
  js += L"if(sb&&!sb.disabled){window.__e2eDonePass=pass;";
  js += L"var swEl=document.getElementById('sw-toggle'),hintEl=document.getElementById('shortcut-hint'),dEl=document.getElementById('dir-input');";
  js += L"post({type:'e2eProbeReport',probe:'step1_start',pass:pass,dirValue:dEl?dEl.value:'',toggleAria:swEl?swEl.getAttribute('aria-checked'):'',hintText:hintEl?hintEl.textContent:''});";
  js += L"sb.click();}";
  js += L"})();";
  return js;
}

static std::wstring BuildE2eStep3Script() {
  std::wstring action = ReadEnvString(L"ROAMER_E2E_STEP3_ACTION");
  if (action.empty()) action = L"close";
  std::wstring js = L"(function(){";
  js += L"var s3=document.getElementById('stage-step-3');if(!s3||s3.classList.contains('hidden'))return;";
  js += L"if(window.__e2eStep3Done)return;";
  js += L"var act=\"" + JsonEscape(action) + L"\";";
  js += L"var btnId=(act==='run')?'btn-finish-run':((act==='win_close')?'btn-win-close':'btn-finish-close');";
  js += L"var b=document.getElementById(btnId)||document.getElementById('btn-finish-close');";
  js += L"if(b&&!b.disabled){window.__e2eStep3Done=true;";
  js += L"var fd=document.getElementById('final-dir'),uc=document.getElementById('un-finish-copy');";
  js += L"window.chrome.webview.postMessage(JSON.stringify({type:'e2eProbeReport',probe:'step3_finish',action:act,finalDir:fd?fd.textContent:'',unCopy:uc?uc.textContent:''}));";
  js += L"b.click();}";
  js += L"})();";
  return js;
}

static void FinishModalLoop(const wchar_t *result) {
  if (g_state.hwnd) {
    KillTimer(g_state.hwnd, TIMER_E2E_AUTO_FLOW);
  }
  g_state.modalResult = result;
  g_state.modalDone = true;
  if (g_state.hwnd) {
    PostMessageW(g_state.hwnd, WM_NULL, 0, 0);
  }
}

static void HandleWebMessage(const std::wstring &msgJson) {
  std::wstring type = ExtractJsonStringField(msgJson, L"type");
  if (type == L"e2eProbeReport") {
    AppendE2eStateLog(msgJson);
    return;
  }
  if (type == L"ready") {
    g_state.webviewReady = true;
    SendInitPayload();
    RevealWizardWindow();
    if (g_state.initialStep == 2) {
      FinishModalLoop(L"ready");
    } else if (g_state.e2eAutoFlow && g_state.initialStep == 1 && g_state.hwnd) {
      g_state.e2eAutoTicks = 0;
      SetTimer(g_state.hwnd, TIMER_E2E_AUTO_FLOW, 80, nullptr);
    }
  } else if (type == L"dragWindow") {
    // Post asynchronously outside WebMessageReceived COM callback so Win32 MoveSize modal loop
    // can NEVER block WebMessageReceived::Invoke on the stack across a Step 2 -> Step 3 transition!
    if (g_state.hwnd && !g_state.headlessTest) {
      PostMessageW(g_state.hwnd, WM_ROAMER_BEGIN_DRAG, 0, 0);
    }
  } else if (type == L"minimize") {
    if (g_state.hwnd && !g_state.headlessTest) {
      ShowWindow(g_state.hwnd, SW_MINIMIZE);
    }
  } else if (type == L"cancel") {
    AppendE2eStateLog(L"{\"event\":\"webAction\",\"action\":\"cancel\"}");
    FinishModalLoop(L"cancel");
  } else if (type == L"checkDir") {
    std::wstring candidate = ExtractJsonStringField(msgJson, L"instDir");
    ULONGLONG freeBytes = 0;
    bool valid = ProbeDirectoryFreeBytes(candidate, &freeBytes);
    std::wstring resp = L"{\"type\":\"dirChecked\",\"fromBrowse\":false,\"dirValid\":";
    resp += (valid ? L"true" : L"false");
    resp += L",\"freeBytes\":";
    resp += std::to_wstring(freeBytes);
    resp += L"}";
    PostJsonToWebView(resp);
  } else if (type == L"browseDir") {
    std::wstring currentDir = ExtractJsonStringField(msgJson, L"instDir");
    HandleBrowseFolder(currentDir.empty() ? g_state.instDir : currentDir);
  } else if (type == L"start") {
    std::wstring chosenScope = ExtractJsonStringField(msgJson, L"scope");
    std::wstring chosenDir = ExtractJsonStringField(msgJson, L"instDir");
    std::wstring chosenToggle = ExtractJsonStringField(msgJson, L"toggle");
    g_state.scope = (chosenScope == L"user") ? L"user" : L"all";
    if (!chosenDir.empty()) g_state.instDir = chosenDir;
    g_state.toggleState = (chosenToggle == L"1");
    AppendE2eStateLog(
      L"{\"event\":\"webAction\",\"action\":\"start\",\"scope\":\"" + JsonEscape(g_state.scope) +
      L"\",\"instDir\":\"" + JsonEscape(g_state.instDir) +
      L"\",\"toggle\":\"" + (g_state.toggleState ? L"1" : L"0") + L"\"}"
    );
    FinishModalLoop(L"start");
  } else if (type == L"finishClose") {
    AppendE2eStateLog(L"{\"event\":\"webAction\",\"action\":\"finishClose\"}");
    FinishModalLoop(L"close");
  } else if (type == L"finishRun") {
    AppendE2eStateLog(L"{\"event\":\"webAction\",\"action\":\"finishRun\"}");
    FinishModalLoop(L"run");
  }
}

static LRESULT CALLBACK WizardWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_SIZE:
      SyncWebViewBounds();
      return 0;
    case WM_DPICHANGED: {
      const RECT *suggested = reinterpret_cast<const RECT *>(lParam);
      if (suggested) {
        SetWindowPos(
          hwnd,
          nullptr,
          suggested->left,
          suggested->top,
          suggested->right - suggested->left,
          suggested->bottom - suggested->top,
          SWP_NOZORDER | SWP_NOACTIVATE
        );
      }
      SyncWebViewBounds();
      return 0;
    }
    case WM_ERASEBKGND: {
      HDC hdc = reinterpret_cast<HDC>(wParam);
      RECT rc = {};
      GetClientRect(hwnd, &rc);
      FillRect(hdc, &rc, g_state.bgBrush);
      return 1;
    }
    case WM_TIMER:
      if (wParam == TIMER_POLL_PROGRESS) {
        PollNsisInstFilesProgress();
        return 0;
      }
      if (wParam == TIMER_INIT_WATCHDOG) {
        KillTimer(hwnd, TIMER_INIT_WATCHDOG);
        if (!g_state.webviewReady) {
          FinishModalLoop(L"init_error");
        }
        return 0;
      }
      if (wParam == TIMER_E2E_AUTO_FLOW) {
        g_state.e2eAutoTicks += 1;
        if (g_state.e2eAutoTicks > 100) {
          KillTimer(hwnd, TIMER_E2E_AUTO_FLOW);
          return 0;
        }
        if (g_state.webview) {
          if (g_state.initialStep == 1) {
            std::wstring script = BuildE2eStep1Script();
            g_state.webview->ExecuteScript(script.c_str(), nullptr);
          } else if (g_state.initialStep == 3) {
            std::wstring script = BuildE2eStep3Script();
            g_state.webview->ExecuteScript(script.c_str(), nullptr);
          }
        }
        return 0;
      }
      break;
    case WM_ROAMER_BEGIN_DRAG:
      if (!g_state.headlessTest && (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0) {
        ReleaseCapture();
        SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
      }
      return 0;
    case WM_CLOSE:
      if (g_state.initialStep == 2 && !g_state.modalDone) {
        // Prevent accidental Alt+F4 mid-extraction corruption
        return 0;
      }
      if (g_state.initialStep == 2) {
        HWND hNext = g_state.hwndParent ? GetDlgItem(g_state.hwndParent, 1) : nullptr;
        HWND hCancel = g_state.hwndParent ? GetDlgItem(g_state.hwndParent, 2) : nullptr;
        if ((hNext && IsWindowEnabled(hNext)) || (hCancel && IsWindowEnabled(hCancel))) {
          PostMessageW(g_state.hwndParent, WM_CLOSE, 0, 0);
        }
        return 0;
      }
      FinishModalLoop((g_state.initialStep == 3) ? L"close" : L"cancel");
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

static bool CreateFramelessHostWindow(const std::wstring &windowTitle) {
  static bool s_classRegistered = false;
  const wchar_t *kClassName = L"RoamerWebView2SetupWnd";
  if (!s_classRegistered) {
    WNDCLASSEXW wc = {};
    wc.cbSize = sizeof(wc);
    wc.style = CS_HREDRAW | CS_VREDRAW | (IsWindows11OrGreater() ? 0 : CS_DROPSHADOW);
    wc.lpfnWndProc = WizardWndProc;
    wc.hInstance = g_hModule;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.lpszClassName = kClassName;
    if (RegisterClassExW(&wc)) {
      s_classRegistered = true;
    }
  }

  g_state.isDark = IsSystemDarkMode();
  g_state.bgBrush = CreateSolidBrush(g_state.isDark ? RGB(31, 34, 40) : RGB(255, 255, 255));

  POINT pt = {};
  GetCursorPos(&pt);
  HMONITOR hMon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
  MONITORINFO mi = {};
  mi.cbSize = sizeof(mi);
  RECT workArea = {0, 0, 1920, 1080};
  if (GetMonitorInfoW(hMon, &mi)) {
    workArea = mi.rcWork;
  }

  UINT dpi = GetWindowDpiSafe(g_state.hwndParent);
  int physW = MulDiv(LOGICAL_WIN_WIDTH, static_cast<int>(dpi), 96);
  int physH = MulDiv(LOGICAL_WIN_HEIGHT, static_cast<int>(dpi), 96);
  int posX = workArea.left + ((workArea.right - workArea.left) - physW) / 2;
  int posY = workArea.top + ((workArea.bottom - workArea.top) - physH) / 2;
  DWORD exStyle = WS_EX_APPWINDOW;

  g_state.headlessTest = IsHeadlessTestMode();
  if (g_state.headlessTest) {
    posX = GetSystemMetrics(SM_XVIRTUALSCREEN) + GetSystemMetrics(SM_CXVIRTUALSCREEN) + 320;
    posY = GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN) + 320;
    exStyle = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED;
  }

  g_state.hwnd = CreateWindowExW(
    exStyle,
    kClassName,
    windowTitle.c_str(),
    WS_POPUP | WS_MINIMIZEBOX | WS_SYSMENU | WS_CLIPCHILDREN,
    posX,
    posY,
    physW,
    physH,
    nullptr,
    nullptr,
    g_hModule,
    nullptr
  );
  if (!g_state.hwnd) return false;

  if (g_state.headlessTest) {
    SetLayeredWindowAttributes(g_state.hwnd, 0, 1, LWA_ALPHA);
  }

  // Inherit brand icon from NSIS parent window for Windows taskbar / Alt+Tab
  if (g_state.hwndParent) {
    HICON hBig = reinterpret_cast<HICON>(SendMessageW(g_state.hwndParent, WM_GETICON, ICON_BIG, 0));
    HICON hSmall = reinterpret_cast<HICON>(SendMessageW(g_state.hwndParent, WM_GETICON, ICON_SMALL, 0));
    if (!hBig) hBig = reinterpret_cast<HICON>(GetClassLongPtrW(g_state.hwndParent, GCLP_HICON));
    if (!hSmall) hSmall = reinterpret_cast<HICON>(GetClassLongPtrW(g_state.hwndParent, GCLP_HICONSM));
    if (hBig) SendMessageW(g_state.hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(hBig));
    if (hSmall) SendMessageW(g_state.hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(hSmall));
  }

  // Apply Windows 11 DWM rounded corners & dark mode border alignment
  BOOL darkFlag = g_state.isDark ? TRUE : FALSE;
  DwmSetWindowAttribute(g_state.hwnd, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &darkFlag, sizeof(darkFlag));
  DWORD cornerPref = 2 /* DWMWCP_ROUND */;
  DwmSetWindowAttribute(g_state.hwnd, 33 /* DWMWA_WINDOW_CORNER_PREFERENCE */, &cornerPref, sizeof(cornerPref));

  return true;
}

static bool InitializeWebView2Instance() {
  // NSIS 3.x InitPluginsDir creates $PLUGINSDIR with a restricted DACL that blocks WebView2's
  // AppContainer renderer from opening file:/// URLs directly (ERR_ACCESS_DENIED).
  // Read the self-contained HTML bytes in-process (where NSIS owns $PLUGINSDIR) and serve them
  // from memory over a virtual intercepted https://roamer.installer/index.html origin.
  if (!ReadUtf8FileBytes(g_state.htmlPath, &g_state.htmlBytes)) {
    return false;
  }

  wchar_t tempBase[MAX_PATH] = {};
  GetTempPathW(MAX_PATH, tempBase);
  SweepStaleWebView2TempDirs(tempBase);
  wchar_t udfBuf[MAX_PATH] = {};
  swprintf_s(udfBuf, L"%sroamer-wv2-%lu", tempBase, GetCurrentProcessId());
  g_state.udfDir = udfBuf;

  auto *envCb = MakeCallback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
    [](HRESULT envHr, ICoreWebView2Environment *createdEnv) -> HRESULT {
      if (FAILED(envHr) || !createdEnv || !g_state.hwnd) {
        FinishModalLoop(L"init_error");
        return S_OK;
      }
      g_state.env = createdEnv;
      g_state.env->AddRef();

      auto *ctrlCb = MakeCallback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
        [](HRESULT ctrlHr, ICoreWebView2Controller *createdCtrl) -> HRESULT {
          if (FAILED(ctrlHr) || !createdCtrl || !g_state.hwnd) {
            FinishModalLoop(L"init_error");
            return S_OK;
          }
          g_state.controller = createdCtrl;
          g_state.controller->AddRef();

          // Match WebView2 backdrop color to system light/dark mode to prevent white flash
          ICoreWebView2Controller2 *ctrl2 = nullptr;
          if (SUCCEEDED(g_state.controller->QueryInterface(IID_PPV_ARGS(&ctrl2))) && ctrl2) {
            COREWEBVIEW2_COLOR bg = g_state.isDark
              ? COREWEBVIEW2_COLOR{255, 31, 34, 40}
              : COREWEBVIEW2_COLOR{255, 255, 255, 255};
            ctrl2->put_DefaultBackgroundColor(bg);
            ctrl2->Release();
          }

          g_state.controller->get_CoreWebView2(&g_state.webview);
          if (!g_state.webview) {
            FinishModalLoop(L"init_error");
            return S_OK;
          }

          ICoreWebView2Settings *settings = nullptr;
          if (SUCCEEDED(g_state.webview->get_Settings(&settings)) && settings) {
            settings->put_IsScriptEnabled(TRUE);
            settings->put_IsWebMessageEnabled(TRUE);
            settings->put_AreDefaultContextMenusEnabled(FALSE);
            settings->put_AreDevToolsEnabled(FALSE);
            settings->put_IsStatusBarEnabled(FALSE);
            settings->put_IsZoomControlEnabled(FALSE);
            settings->Release();
          }

          g_state.webview->AddWebResourceRequestedFilter(
            L"https://roamer.installer/*",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL
          );

          EventRegistrationToken resToken = {};
          auto *resCb = MakeCallback<ICoreWebView2WebResourceRequestedEventHandler>(
            [](ICoreWebView2 *, ICoreWebView2WebResourceRequestedEventArgs *args) -> HRESULT {
              if (!args || !g_state.env || g_state.htmlBytes.empty()) return S_OK;
              IStream *memStream = SHCreateMemStream(
                reinterpret_cast<const BYTE *>(g_state.htmlBytes.data()),
                static_cast<UINT>(g_state.htmlBytes.size())
              );
              if (!memStream) return S_OK;
              ICoreWebView2WebResourceResponse *response = nullptr;
              HRESULT respHr = g_state.env->CreateWebResourceResponse(
                memStream,
                200,
                L"OK",
                L"Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store",
                &response
              );
              if (SUCCEEDED(respHr) && response) {
                args->put_Response(response);
                response->Release();
              }
              memStream->Release();
              return S_OK;
            }
          );
          g_state.webview->add_WebResourceRequested(resCb, &resToken);
          resCb->Release();

          EventRegistrationToken navToken = {};
          auto *navCb = MakeCallback<ICoreWebView2NavigationCompletedEventHandler>(
            [](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *args) -> HRESULT {
              BOOL ok = FALSE;
              if (!args || FAILED(args->get_IsSuccess(&ok)) || !ok) {
                if (!g_state.webviewReady) {
                  FinishModalLoop(L"init_error");
                }
              }
              return S_OK;
            }
          );
          g_state.webview->add_NavigationCompleted(navCb, &navToken);
          navCb->Release();

          EventRegistrationToken msgToken = {};
          auto *msgCb = MakeCallback<ICoreWebView2WebMessageReceivedEventHandler>(
            [](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *args) -> HRESULT {
              LPWSTR raw = nullptr;
              if (args && SUCCEEDED(args->TryGetWebMessageAsString(&raw)) && raw) {
                std::wstring payload(raw);
                CoTaskMemFree(raw);
                HandleWebMessage(payload);
              }
              return S_OK;
            }
          );
          g_state.webview->add_WebMessageReceived(msgCb, &msgToken);
          msgCb->Release();

          SyncWebViewBounds();
          g_state.controller->put_IsVisible(TRUE);
          g_state.webview->Navigate(L"https://roamer.installer/index.html");
          return S_OK;
        }
      );

      createdEnv->CreateCoreWebView2Controller(g_state.hwnd, ctrlCb);
      ctrlCb->Release();
      return S_OK;
    }
  );

  HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
    nullptr,
    g_state.udfDir.c_str(),
    nullptr,
    envCb
  );
  envCb->Release();

  if (FAILED(hr) || g_state.modalResult == L"init_error") {
    return false;
  }

  SetTimer(g_state.hwnd, TIMER_INIT_WATCHDOG, 5000, nullptr);
  return true;
}

static void PumpModalLoop() {
  MSG msg = {};
  while (!g_state.modalDone) {
    BOOL ret = GetMessageW(&msg, nullptr, 0, 0);
    if (ret <= 0) {
      g_state.modalDone = true;
      break;
    }
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
}

static UINT_PTR __cdecl NsisPluginCallback(enum NSPIM event) {
  if (event == NSPIM_GUIUNLOAD || event == NSPIM_UNLOAD) {
    DestroyInstallerWindow();
  }
  return 0;
}

static void RegisterPinCallback(extra_parameters *extra) {
  if (!g_callbackRegistered && extra && extra->RegisterPluginCallback && g_hModule) {
    extra->RegisterPluginCallback(g_hModule, NsisPluginCallback);
    g_callbackRegistered = true;
  }
}

// ---------------------------------------------------------------------------
// Missing WebView2 Runtime Two-Choice Dialog
// ---------------------------------------------------------------------------
static std::wstring ShowMissingRuntimeDialog(HWND hwndOwner, const std::wstring &productName) {
  std::wstring forcedChoice = ReadEnvString(L"ROAMER_E2E_MISSING_RUNTIME_CHOICE");
  if (!forcedChoice.empty()) {
    AppendE2eStateLog(
      L"{\"event\":\"missingRuntimeChoice\",\"choice\":\"" + JsonEscape(forcedChoice) + L"\"}"
    );
    return forcedChoice;
  }

  std::wstring winTitle = productName + L" 安装向导";
  const wchar_t *mainHeader = L"未检测到 Microsoft Edge WebView2 运行时";
  const wchar_t *bodyText =
    L"当前精简系统缺少 WebView2 组件，无法加载新版可视化向导界面。\n\n"
    L"你可以选择在线下载安装 WebView2 运行时，或直接使用内置原生简版界面继续。";

  const TASKDIALOG_BUTTON buttons[] = {
    {101, L"在线下载安装 WebView2\n打开微软官方 WebView2 常青版引导安装程序页面"},
    {102, L"使用原生简版界面继续\n无需联网，直接通过内置原生向导完成操作"},
  };

  TASKDIALOGCONFIG tdc = {};
  tdc.cbSize = sizeof(tdc);
  tdc.hwndParent = hwndOwner;
  tdc.dwFlags = TDF_USE_COMMAND_LINKS | TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW;
  tdc.dwCommonButtons = TDCBF_CANCEL_BUTTON;
  tdc.pszWindowTitle = winTitle.c_str();
  tdc.pszMainIcon = TD_INFORMATION_ICON;
  tdc.pszMainInstruction = mainHeader;
  tdc.pszContent = bodyText;
  tdc.pButtons = buttons;
  tdc.cButtons = ARRAYSIZE(buttons);
  tdc.nDefaultButton = 101;

  int pressed = 0;
  HRESULT hr = TaskDialogIndirect(&tdc, &pressed, nullptr, nullptr);
  if (FAILED(hr)) {
    std::wstring fallbackMsg =
      L"当前精简系统缺少 Microsoft Edge WebView2 运行时。\n\n"
      L"点击「是」打开微软官方页面下载安装 WebView2；\n"
      L"点击「否」直接使用内置原生简版界面继续；\n"
      L"点击「取消」退出向导。";
    int mb = MessageBoxW(
      hwndOwner,
      fallbackMsg.c_str(),
      winTitle.c_str(),
      MB_YESNOCANCEL | MB_ICONINFORMATION | MB_SETFOREGROUND
    );
    if (mb == IDYES) pressed = 101;
    else if (mb == IDNO) pressed = 102;
    else pressed = IDCANCEL;
  }

  if (pressed == 101) {
    ShellExecuteW(
      nullptr,
      L"open",
      L"https://go.microsoft.com/fwlink/p/?LinkId=2124703",
      nullptr,
      nullptr,
      SW_SHOWNORMAL
    );
    return L"download_quit";
  }
  if (pressed == 102) {
    return L"fallback";
  }
  return L"cancel";
}

// ---------------------------------------------------------------------------
// Exported NSIS Plugin Functions
// ---------------------------------------------------------------------------
extern "C" __declspec(dllexport) void __cdecl CheckAndPrepareRuntime(
  HWND hwndParent,
  int string_size,
  wchar_t * /*variables*/,
  stack_t **stacktop,
  extra_parameters *extra
) {
  RegisterPinCallback(extra);
  HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
  if (hUser32) {
    typedef BOOL(WINAPI * SetDpiCtxFn)(HANDLE);
    auto setCtx = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(hUser32, "SetProcessDpiAwarenessContext"));
    if (setCtx) {
      setCtx(reinterpret_cast<HANDLE>(static_cast<INT_PTR>(-4))); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    }
  }
  EnsureComInitialized();

  std::wstring productName = PopNsisString(stacktop);
  if (productName.empty()) productName = L"ChatRoamer";

  wchar_t forceMissing[16] = {};
  if (GetEnvironmentVariableW(L"ROAMER_FORCE_MISSING_WEBVIEW2", forceMissing, ARRAYSIZE(forceMissing)) > 0 &&
      wcscmp(forceMissing, L"1") == 0) {
    PushNsisString(stacktop, string_size, ShowMissingRuntimeDialog(hwndParent, productName));
    return;
  }

  LPWSTR versionStr = nullptr;
  HRESULT hr = GetAvailableCoreWebView2BrowserVersionString(nullptr, &versionStr);
  bool hasRuntime = SUCCEEDED(hr) && versionStr != nullptr && versionStr[0] != L'\0' &&
                    wcscmp(versionStr, L"0.0.0.0") != 0;
  if (versionStr) {
    CoTaskMemFree(versionStr);
  }

  if (hasRuntime) {
    PushNsisString(stacktop, string_size, L"ok");
  } else {
    PushNsisString(stacktop, string_size, ShowMissingRuntimeDialog(hwndParent, productName));
  }
}

extern "C" __declspec(dllexport) void __cdecl ShowSetupModal(
  HWND hwndParent,
  int string_size,
  wchar_t * /*variables*/,
  stack_t **stacktop,
  extra_parameters *extra
) {
  RegisterPinCallback(extra);
  HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
  if (hUser32) {
    typedef BOOL(WINAPI * SetDpiCtxFn)(HANDLE);
    auto setCtx = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(hUser32, "SetProcessDpiAwarenessContext"));
    if (setCtx) {
      setCtx(reinterpret_cast<HANDLE>(static_cast<INT_PTR>(-4))); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    }
  }
  EnsureComInitialized();

  g_state.execFlags = extra ? extra->exec_flags : nullptr;
  g_state.headlessTest = IsHeadlessTestMode();
  g_state.e2eAutoFlow =
    IsEnvFlagEnabled(L"ROAMER_E2E_AUTO_FLOW") || !ReadEnvString(L"ROAMER_E2E_STEP1_ACTION").empty();

  std::wstring argMode = PopNsisString(stacktop);
  std::wstring argHtmlPath = PopNsisString(stacktop);
  std::wstring argScope = PopNsisString(stacktop);
  std::wstring argInstDir = PopNsisString(stacktop);
  std::wstring argDefaultMachineDir = PopNsisString(stacktop);
  std::wstring argDefaultUserDir = PopNsisString(stacktop);
  std::wstring argDefaultLeafName = PopNsisString(stacktop);
  std::wstring reqKbStr = PopNsisString(stacktop);
  bool argIsAdmin = (PopNsisString(stacktop) == L"1");
  bool argHasPerMachine = (PopNsisString(stacktop) == L"1");
  bool argHasPerUser = (PopNsisString(stacktop) == L"1");
  bool argToggleState = (PopNsisString(stacktop) == L"1");
  std::wstring windowTitle = PopNsisString(stacktop);

  if (IsEnvFlagEnabled(L"ROAMER_E2E_SIMULATE_NON_ADMIN")) {
    argIsAdmin = false;
  }
  std::wstring overrideReqKb = ReadEnvString(L"ROAMER_E2E_REQUIRED_KB");
  if (!overrideReqKb.empty()) {
    reqKbStr = overrideReqKb;
  }

  g_state.hwndParent = hwndParent;
  if (hwndParent) {
    ShowWindow(hwndParent, SW_HIDE);
  }

  // Seamless resume on the already-open Step 1 window when user cancels UAC elevation prompt!
  if (g_state.hwnd && g_state.webview && g_state.initialStep == 1) {
    g_state.setupPassCount += 1;
    g_state.isAdmin = argIsAdmin;
    g_state.modalDone = false;
    g_state.modalResult.clear();
    AppendE2eStateLog(
      L"{\"event\":\"resumeStep1\",\"pass\":" + std::to_wstring(g_state.setupPassCount) + L"}"
    );
    if (g_state.e2eAutoFlow) {
      g_state.e2eAutoTicks = 0;
      SetTimer(g_state.hwnd, TIMER_E2E_AUTO_FLOW, 80, nullptr);
    }
    PumpModalLoop();
  } else {
    DestroyInstallerWindow();
    g_state.headlessTest = IsHeadlessTestMode();
    g_state.e2eAutoFlow =
      IsEnvFlagEnabled(L"ROAMER_E2E_AUTO_FLOW") || !ReadEnvString(L"ROAMER_E2E_STEP1_ACTION").empty();
    g_state.hwndParent = hwndParent;
    g_state.setupPassCount = 1;
    g_state.mode = argMode;
    g_state.htmlPath = argHtmlPath;
    g_state.scope = argScope;
    g_state.instDir = argInstDir;
    g_state.defaultMachineDir = argDefaultMachineDir;
    g_state.defaultUserDir = argDefaultUserDir;
    g_state.defaultLeafName = argDefaultLeafName;
    g_state.isAdmin = argIsAdmin;
    g_state.hasPerMachine = argHasPerMachine;
    g_state.hasPerUser = argHasPerUser;
    g_state.toggleState = argToggleState;

    ULONGLONG reqKb = _wcstoui64(reqKbStr.c_str(), nullptr, 10);
    g_state.requiredBytes = (reqKb > 0 ? reqKb : 262144ULL) * 1024ULL;
    g_state.initialStep = 1;
    g_state.modalDone = false;
    g_state.modalResult.clear();

    if (!CreateFramelessHostWindow(windowTitle.empty() ? L"Setup" : windowTitle) ||
        !InitializeWebView2Instance()) {
      DestroyInstallerWindow();
      if (hwndParent && !g_state.headlessTest) ShowWindow(hwndParent, SW_SHOWNORMAL);
      PushNsisString(stacktop, string_size, L"fallback");
      return;
    }

    PumpModalLoop();
  }

  if (g_state.modalResult == L"init_error") {
    DestroyInstallerWindow();
    if (hwndParent && !g_state.headlessTest) ShowWindow(hwndParent, SW_SHOWNORMAL);
    PushNsisString(stacktop, string_size, L"fallback");
    return;
  }

  if (g_state.modalResult != L"start") {
    DestroyInstallerWindow();
    PushNsisString(stacktop, string_size, L"cancel");
    return;
  }

  // If UAC elevation is required next, keep outer Step 1 window alive as owner for LaunchElevatedStep2
  // so cancelling UAC resumes instantaneously without flicker; otherwise transition in-place to Step 2!
  bool needsElevation = (g_state.scope == L"all" && !g_state.isAdmin);
  if (!needsElevation) {
    if (extra && extra->exec_flags) {
      extra->exec_flags->autoclose = 1;
    }
    g_state.initialStep = 2;
    g_state.lastReportedPct = 4;
    g_state.nextReadyTicks = 0;
    g_state.autoAdvanceSent = false;
    PostJsonToWebView(L"{\"type\":\"setStep\",\"step\":2,\"percent\":4}");
    SetTimer(g_state.hwnd, TIMER_POLL_PROGRESS, 40, nullptr);
  }

  // Push in reverse order so NSIS Pops: action, scope, instDir, toggle
  PushNsisString(stacktop, string_size, g_state.toggleState ? L"1" : L"0");
  PushNsisString(stacktop, string_size, g_state.instDir);
  PushNsisString(stacktop, string_size, g_state.scope);
  PushNsisString(stacktop, string_size, L"start");
}

extern "C" __declspec(dllexport) void __cdecl LaunchElevatedStep2(
  HWND hwndParent,
  int string_size,
  wchar_t * /*variables*/,
  stack_t **stacktop,
  extra_parameters *extra
) {
  RegisterPinCallback(extra);
  std::wstring exePath = PopNsisString(stacktop);
  std::wstring params = PopNsisString(stacktop);

  static int s_simulatedCancelCount = 0;
  if (IsEnvFlagEnabled(L"ROAMER_E2E_SIMULATE_UAC_CANCEL") && s_simulatedCancelCount == 0) {
    s_simulatedCancelCount += 1;
    AppendE2eStateLog(
      L"{\"event\":\"launchElevated\",\"result\":\"simulated_cancel\",\"params\":\"" +
      JsonEscape(params) + L"\"}"
    );
    PushNsisString(stacktop, string_size, L"cancelled");
    return;
  }

  SHELLEXECUTEINFOW sei = {};
  sei.cbSize = sizeof(sei);
  sei.fMask = SEE_MASK_NOCLOSEPROCESS;
  sei.hwnd = g_state.hwnd ? g_state.hwnd : hwndParent;
  sei.lpVerb = L"runas";
  sei.lpFile = exePath.c_str();
  sei.lpParameters = params.c_str();
  sei.nShow = SW_SHOWNORMAL;

  if (ShellExecuteExW(&sei)) {
    if (sei.hProcess) {
      CloseHandle(sei.hProcess);
    }
    AppendE2eStateLog(
      L"{\"event\":\"launchElevated\",\"result\":\"elevated\",\"params\":\"" +
      JsonEscape(params) + L"\"}"
    );
    DestroyInstallerWindow();
    PushNsisString(stacktop, string_size, L"elevated");
    return;
  }

  DWORD err = GetLastError();
  if (err == ERROR_CANCELLED) {
    AppendE2eStateLog(L"{\"event\":\"launchElevated\",\"result\":\"cancelled\"}");
    PushNsisString(stacktop, string_size, L"cancelled");
    return;
  }

  wchar_t errBuf[32] = {};
  swprintf_s(errBuf, L"err_%lu", err);
  AppendE2eStateLog(
    L"{\"event\":\"launchElevated\",\"result\":\"" + std::wstring(errBuf) + L"\"}"
  );
  PushNsisString(stacktop, string_size, errBuf);
}

extern "C" __declspec(dllexport) void __cdecl BeginProgressOnly(
  HWND hwndParent,
  int string_size,
  wchar_t * /*variables*/,
  stack_t **stacktop,
  extra_parameters *extra
) {
  RegisterPinCallback(extra);
  HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
  if (hUser32) {
    typedef BOOL(WINAPI * SetDpiCtxFn)(HANDLE);
    auto setCtx = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(hUser32, "SetProcessDpiAwarenessContext"));
    if (setCtx) {
      setCtx(reinterpret_cast<HANDLE>(static_cast<INT_PTR>(-4))); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    }
  }
  EnsureComInitialized();

  std::wstring mode = PopNsisString(stacktop);
  std::wstring htmlPath = PopNsisString(stacktop);
  std::wstring instDir = PopNsisString(stacktop);
  std::wstring toggleStr = PopNsisString(stacktop);
  std::wstring windowTitle = PopNsisString(stacktop);

  g_state.execFlags = extra ? extra->exec_flags : nullptr;
  if (extra && extra->exec_flags) {
    extra->exec_flags->autoclose = 1;
  }
  g_state.nextReadyTicks = 0;
  g_state.autoAdvanceSent = false;
  g_state.hwndParent = hwndParent;
  if (hwndParent) {
    ShowWindow(hwndParent, SW_HIDE);
  }

  if (g_state.hwnd && g_state.webview) {
    g_state.initialStep = 2;
    g_state.instDir = instDir;
    g_state.toggleState = (toggleStr == L"1");
    PostJsonToWebView(L"{\"type\":\"setStep\",\"step\":2,\"percent\":4}");
    SetTimer(g_state.hwnd, TIMER_POLL_PROGRESS, 40, nullptr);
    PushNsisString(stacktop, string_size, L"ok");
    return;
  }

  g_state.mode = mode;
  g_state.htmlPath = htmlPath;
  g_state.instDir = instDir;
  g_state.toggleState = (toggleStr == L"1");
  g_state.headlessTest = IsHeadlessTestMode();
  g_state.e2eAutoFlow =
    IsEnvFlagEnabled(L"ROAMER_E2E_AUTO_FLOW") || !ReadEnvString(L"ROAMER_E2E_STEP1_ACTION").empty();
  g_state.initialStep = 2;
  g_state.modalDone = false;
  g_state.modalResult.clear();

  if (!CreateFramelessHostWindow(windowTitle.empty() ? L"Setup" : windowTitle) ||
      !InitializeWebView2Instance()) {
    DestroyInstallerWindow();
    if (hwndParent && !g_state.headlessTest) ShowWindow(hwndParent, SW_SHOWNORMAL);
    PushNsisString(stacktop, string_size, L"fallback");
    return;
  }

  PumpModalLoop();

  if (g_state.modalResult == L"init_error") {
    DestroyInstallerWindow();
    if (hwndParent && !g_state.headlessTest) ShowWindow(hwndParent, SW_SHOWNORMAL);
    PushNsisString(stacktop, string_size, L"fallback");
    return;
  }

  SetTimer(g_state.hwnd, TIMER_POLL_PROGRESS, 40, nullptr);
  PushNsisString(stacktop, string_size, L"ok");
}

extern "C" __declspec(dllexport) void __cdecl ShowFinishModal(
  HWND hwndParent,
  int string_size,
  wchar_t * /*variables*/,
  stack_t **stacktop,
  extra_parameters *extra
) {
  RegisterPinCallback(extra);
  HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
  if (hUser32) {
    typedef BOOL(WINAPI * SetDpiCtxFn)(HANDLE);
    auto setCtx = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(hUser32, "SetProcessDpiAwarenessContext"));
    if (setCtx) {
      setCtx(reinterpret_cast<HANDLE>(static_cast<INT_PTR>(-4))); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    }
  }
  EnsureComInitialized();

  g_state.execFlags = extra ? extra->exec_flags : nullptr;
  g_state.headlessTest = IsHeadlessTestMode();
  g_state.e2eAutoFlow =
    IsEnvFlagEnabled(L"ROAMER_E2E_AUTO_FLOW") || !ReadEnvString(L"ROAMER_E2E_STEP1_ACTION").empty() ||
    !ReadEnvString(L"ROAMER_E2E_STEP3_ACTION").empty();
  std::wstring finalDir = PopNsisString(stacktop);
  std::wstring toggleStr = PopNsisString(stacktop);

  g_state.hwndParent = hwndParent;
  if (!finalDir.empty()) g_state.instDir = finalDir;
  g_state.toggleState = (toggleStr == L"1");

  if (!g_state.hwnd || !g_state.webview) {
    DestroyInstallerWindow();
    PushNsisString(stacktop, string_size, L"close");
    return;
  }

  KillTimer(g_state.hwnd, TIMER_POLL_PROGRESS);
  // Cancel any active window drag loop before entering Step 3 finish modal
  ReleaseCapture();
  SendMessageW(g_state.hwnd, WM_CANCELMODE, 0, 0);
  g_state.initialStep = 3;
  g_state.modalDone = false;
  g_state.modalResult = L"close";

  std::wstring msg = L"{\"type\":\"setStep\",\"step\":3,\"percent\":100,\"instDir\":\"";
  msg += JsonEscape(g_state.instDir);
  msg += L"\",\"toggle\":";
  msg += (g_state.toggleState ? L"true" : L"false");
  msg += L"}";
  AppendE2eStateLog(
    L"{\"event\":\"step3Shown\",\"instDir\":\"" + JsonEscape(g_state.instDir) +
    L"\",\"toggle\":" + (g_state.toggleState ? L"true" : L"false") + L"}"
  );
  PostJsonToWebView(msg);
  RevealWizardWindow();
  if (g_state.e2eAutoFlow && g_state.hwnd) {
    g_state.e2eAutoTicks = 0;
    SetTimer(g_state.hwnd, TIMER_E2E_AUTO_FLOW, 80, nullptr);
  }

  PumpModalLoop();

  std::wstring result = (g_state.modalResult == L"run") ? L"run" : L"close";
  DestroyInstallerWindow();
  PushNsisString(stacktop, string_size, result);
}

extern "C" __declspec(dllexport) void __cdecl CloseUi(
  HWND /*hwndParent*/,
  int /*string_size*/,
  wchar_t * /*variables*/,
  stack_t ** /*stacktop*/,
  extra_parameters * /*extra*/
) {
  DestroyInstallerWindow();
}

// Standalone visual preview entrypoint for rundll32 verification:
// rundll32.exe roamer_webview2.dll,PreviewHtmlW <htmlPath> [step] [mode]
#ifdef _M_IX86
#pragma comment(linker, "/EXPORT:PreviewHtmlW=_PreviewHtmlW@16")
#endif
extern "C" __declspec(dllexport) void CALLBACK PreviewHtmlW(
  HWND /*hwnd*/,
  HINSTANCE /*hinst*/,
  LPWSTR lpszCmdLine,
  int /*nCmdShow*/
) {
  HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
  if (hUser32) {
    typedef BOOL(WINAPI * SetDpiCtxFn)(HANDLE);
    auto setCtx = reinterpret_cast<SetDpiCtxFn>(GetProcAddress(hUser32, "SetProcessDpiAwarenessContext"));
    if (setCtx) {
      setCtx(reinterpret_cast<HANDLE>(static_cast<INT_PTR>(-4))); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    }
  }
  EnsureComInitialized();
  int argc = 0;
  LPWSTR *argv = CommandLineToArgvW(lpszCmdLine ? lpszCmdLine : L"", &argc);
  if (!argv || argc < 1) {
    if (argv) LocalFree(argv);
    return;
  }

  g_state.htmlPath = argv[0];
  g_state.initialStep = (argc >= 2) ? _wtoi(argv[1]) : 1;
  if (g_state.initialStep < 1 || g_state.initialStep > 3) g_state.initialStep = 1;
  g_state.mode = (argc >= 3) ? argv[2] : L"install";
  std::wstring customDir = (argc >= 4) ? argv[3] : L"C:\\Program Files\\liaonima";
  LocalFree(argv);

  g_state.scope = L"all";
  g_state.instDir = customDir;
  g_state.defaultMachineDir = customDir;
  g_state.defaultUserDir = L"C:\\Users\\micky\\AppData\\Local\\Programs\\liaonima";
  g_state.defaultLeafName = L"liaonima";
  g_state.requiredBytes = 288ULL * 1024ULL * 1024ULL;
  g_state.isAdmin = true;
  g_state.hasPerMachine = true;
  g_state.hasPerUser = false;
  g_state.toggleState = (g_state.mode != L"uninstall");
  g_state.modalDone = false;

  if (CreateFramelessHostWindow(L"Roamer Installer Preview")) {
    SetWindowPos(g_state.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    if (InitializeWebView2Instance()) {
      int savedStep = g_state.initialStep;
      if (savedStep == 2) {
        MSG msg = {};
        while (!g_state.modalDone || g_state.modalResult == L"ready") {
          if (g_state.modalResult == L"ready") {
            g_state.modalDone = false;
            g_state.modalResult.clear();
            PostJsonToWebView(L"{\"type\":\"progress\",\"percent\":68}");
          }
          BOOL ret = GetMessageW(&msg, nullptr, 0, 0);
          if (ret <= 0) break;
          TranslateMessage(&msg);
          DispatchMessageW(&msg);
        }
      } else {
        PumpModalLoop();
      }
    }
  }
  DestroyInstallerWindow();
}

BOOL APIENTRY DllMain(HMODULE hModule, DWORD ul_reason_for_call, LPVOID /*lpReserved*/) {
  if (ul_reason_for_call == DLL_PROCESS_ATTACH) {
    g_hModule = hModule;
    DisableThreadLibraryCalls(hModule);
  }
  return TRUE;
}
