#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN

#include <windows.h>
#include <objbase.h>
#include <shlwapi.h>
#include <wincodec.h>
#include <d2d1_3.h>
#include <stdio.h>
#include <stdlib.h>

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "d2d1.lib")

template <typename T>
static void SafeRelease(T **pp) {
  if (pp && *pp) {
    (*pp)->Release();
    *pp = nullptr;
  }
}

int wmain(int argc, wchar_t *argv[]) {
  if (argc < 3) {
    fwprintf(stderr, L"Usage: roamer_svg2png <input.svg> <output.png> [size]\n");
    return 2;
  }
  const wchar_t *svgPath = argv[1];
  const wchar_t *pngPath = argv[2];
  UINT size = 512;
  if (argc >= 4) {
    int parsed = _wtoi(argv[3]);
    if (parsed >= 16 && parsed <= 2048) {
      size = static_cast<UINT>(parsed);
    }
  }

  HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  if (FAILED(hr)) {
    fwprintf(stderr, L"CoInitializeEx failed: 0x%08X\n", static_cast<unsigned>(hr));
    return 1;
  }

  IWICImagingFactory *wicFactory = nullptr;
  IWICBitmap *wicBitmap = nullptr;
  ID2D1Factory1 *d2dFactory = nullptr;
  ID2D1RenderTarget *renderTarget = nullptr;
  ID2D1DeviceContext5 *dc5 = nullptr;
  IStream *svgStream = nullptr;
  ID2D1SvgDocument *svgDoc = nullptr;
  IWICStream *outStream = nullptr;
  IWICBitmapEncoder *encoder = nullptr;
  IWICBitmapFrameEncode *frame = nullptr;
  IWICFormatConverter *converter = nullptr;

  int exitCode = 1;

  do {
    hr = CoCreateInstance(
      CLSID_WICImagingFactory,
      nullptr,
      CLSCTX_INPROC_SERVER,
      IID_PPV_ARGS(&wicFactory)
    );
    if (FAILED(hr)) {
      fwprintf(stderr, L"CLSID_WICImagingFactory failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = wicFactory->CreateBitmap(
      size,
      size,
      GUID_WICPixelFormat32bppPBGRA,
      WICBitmapCacheOnLoad,
      &wicBitmap
    );
    if (FAILED(hr)) {
      fwprintf(stderr, L"CreateBitmap failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = D2D1CreateFactory(
      D2D1_FACTORY_TYPE_SINGLE_THREADED,
      __uuidof(ID2D1Factory1),
      reinterpret_cast<void **>(&d2dFactory)
    );
    if (FAILED(hr)) {
      fwprintf(stderr, L"D2D1CreateFactory failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    D2D1_RENDER_TARGET_PROPERTIES rtProps = D2D1::RenderTargetProperties(
      D2D1_RENDER_TARGET_TYPE_DEFAULT,
      D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED),
      96.0f,
      96.0f
    );
    hr = d2dFactory->CreateWicBitmapRenderTarget(wicBitmap, &rtProps, &renderTarget);
    if (FAILED(hr)) {
      fwprintf(stderr, L"CreateWicBitmapRenderTarget failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = renderTarget->QueryInterface(IID_PPV_ARGS(&dc5));
    if (FAILED(hr) || !dc5) {
      fwprintf(stderr, L"ID2D1DeviceContext5 unavailable: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = SHCreateStreamOnFileEx(
      svgPath,
      STGM_READ | STGM_SHARE_DENY_WRITE,
      FILE_ATTRIBUTE_NORMAL,
      FALSE,
      nullptr,
      &svgStream
    );
    if (FAILED(hr)) {
      fwprintf(stderr, L"Cannot open SVG file: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    D2D1_SIZE_F viewport = D2D1::SizeF(static_cast<FLOAT>(size), static_cast<FLOAT>(size));
    hr = dc5->CreateSvgDocument(svgStream, viewport, &svgDoc);
    if (FAILED(hr) || !svgDoc) {
      fwprintf(stderr, L"CreateSvgDocument failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    dc5->BeginDraw();
    dc5->Clear(D2D1::ColorF(0, 0.0f));
    dc5->DrawSvgDocument(svgDoc);
    hr = dc5->EndDraw();
    if (FAILED(hr)) {
      fwprintf(stderr, L"DrawSvgDocument EndDraw failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = wicFactory->CreateFormatConverter(&converter);
    if (FAILED(hr)) break;
    hr = converter->Initialize(
      wicBitmap,
      GUID_WICPixelFormat32bppRGBA,
      WICBitmapDitherTypeNone,
      nullptr,
      0.0,
      WICBitmapPaletteTypeCustom
    );
    if (FAILED(hr)) {
      fwprintf(stderr, L"FormatConverter Initialize failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = wicFactory->CreateStream(&outStream);
    if (FAILED(hr)) break;
    hr = outStream->InitializeFromFilename(pngPath, GENERIC_WRITE);
    if (FAILED(hr)) {
      fwprintf(stderr, L"Cannot open output PNG: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }

    hr = wicFactory->CreateEncoder(GUID_ContainerFormatPng, nullptr, &encoder);
    if (FAILED(hr)) break;
    hr = encoder->Initialize(outStream, WICBitmapEncoderNoCache);
    if (FAILED(hr)) break;
    hr = encoder->CreateNewFrame(&frame, nullptr);
    if (FAILED(hr)) break;
    hr = frame->Initialize(nullptr);
    if (FAILED(hr)) break;
    hr = frame->SetSize(size, size);
    if (FAILED(hr)) break;
    WICPixelFormatGUID outFmt = GUID_WICPixelFormat32bppRGBA;
    hr = frame->SetPixelFormat(&outFmt);
    if (FAILED(hr)) break;
    hr = frame->WriteSource(converter, nullptr);
    if (FAILED(hr)) {
      fwprintf(stderr, L"WriteSource failed: 0x%08X\n", static_cast<unsigned>(hr));
      break;
    }
    hr = frame->Commit();
    if (FAILED(hr)) break;
    hr = encoder->Commit();
    if (FAILED(hr)) break;

    exitCode = 0;
  } while (false);

  SafeRelease(&frame);
  SafeRelease(&encoder);
  SafeRelease(&outStream);
  SafeRelease(&converter);
  SafeRelease(&svgDoc);
  SafeRelease(&svgStream);
  SafeRelease(&dc5);
  SafeRelease(&renderTarget);
  SafeRelease(&d2dFactory);
  SafeRelease(&wicBitmap);
  SafeRelease(&wicFactory);

  CoUninitialize();
  return exitCode;
}
