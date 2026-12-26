"""Which OpenGL pixel formats does this Mac (or macOS VM) offer? No dependencies.

Kivy's SDL2 window asks for an *accelerated* pixel format (SDL_GL_ACCELERATED_VISUAL=1).
This asks CGL for the same thing, for one without that flag, and for Apple's
software renderer, and prints the renderer each gets. Also reports Metal.
Run inside the VM: python3 vm-gl-check.py
"""
import ctypes
import ctypes.util

GL = ctypes.CDLL("/System/Library/Frameworks/OpenGL.framework/OpenGL")
GL.CGLChoosePixelFormat.argtypes = [ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_int)]
GL.CGLCreateContext.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
GL.CGLSetCurrentContext.argtypes = [ctypes.c_void_p]
GL.CGLDestroyContext.argtypes = [ctypes.c_void_p]
GL.CGLDestroyPixelFormat.argtypes = [ctypes.c_void_p]
GL.glGetString.restype = ctypes.c_char_p
GL.glGetString.argtypes = [ctypes.c_uint]

ACCELERATED, DOUBLE, COLOR, ALPHA, DEPTH, STENCIL, RENDERER_ID = 73, 5, 8, 11, 12, 13, 70
SOFTWARE = 0x00020400  # kCGLRendererGenericFloatID
BASE = [DOUBLE, COLOR, 24, ALPHA, 8, DEPTH, 16, STENCIL, 8]


def try_format(label, attrs):
    arr = (ctypes.c_int * (len(attrs) + 1))(*attrs, 0)
    pix, n = ctypes.c_void_p(), ctypes.c_int()
    err = GL.CGLChoosePixelFormat(arr, ctypes.byref(pix), ctypes.byref(n))
    if err or not pix.value:
        print(f"{label}: no pixel format (CGL error {err})")
        return
    ctx = ctypes.c_void_p()
    err = GL.CGLCreateContext(pix, None, ctypes.byref(ctx))
    if err:
        print(f"{label}: pixel format ok, context failed (CGL error {err})")
        GL.CGLDestroyPixelFormat(pix)
        return
    GL.CGLSetCurrentContext(ctx)
    renderer = GL.glGetString(0x1F01)
    version = GL.glGetString(0x1F02)
    print(f"{label}: ok, renderer {renderer!r}, version {version!r}")
    GL.CGLSetCurrentContext(None)
    GL.CGLDestroyContext(ctx)
    GL.CGLDestroyPixelFormat(pix)


try_format("accelerated (what Kivy asks)", [ACCELERATED] + BASE)
try_format("no preference", BASE)
try_format("software renderer", [RENDERER_ID, SOFTWARE] + BASE)

objc = ctypes.CDLL(ctypes.util.find_library("objc"))
metal = ctypes.CDLL("/System/Library/Frameworks/Metal.framework/Metal")
metal.MTLCreateSystemDefaultDevice.restype = ctypes.c_void_p
dev = metal.MTLCreateSystemDefaultDevice()
if not dev:
    print("metal: no device")
else:
    objc.sel_registerName.restype = ctypes.c_void_p
    objc.sel_registerName.argtypes = [ctypes.c_char_p]
    send = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", objc))
    name = send(dev, objc.sel_registerName(b"name"))
    utf8 = ctypes.CFUNCTYPE(ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", objc))
    print("metal: device", utf8(name, objc.sel_registerName(b"UTF8String")))
