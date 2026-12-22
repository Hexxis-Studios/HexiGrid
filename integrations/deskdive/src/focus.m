// Keep Quartz display points separate from DeskDive's physical pixels.
#import <ApplicationServices/ApplicationServices.h>
#include <stdbool.h>
#include <stdio.h>

static CGPoint pointer(void) {
    CGEventRef event = CGEventCreate(NULL);
    if (!event) return CGPointMake(-1e9, -1e9);
    CGPoint p = CGEventGetLocation(event);
    CFRelease(event);
    return p;
}

bool hg_display_cursor(uint32_t display, double *x, double *y) {
    CGPoint p = pointer();
    CGRect bounds = CGDisplayBounds(display);
    if (!CGRectContainsPoint(bounds,p)) return false;
    *x = p.x - bounds.origin.x;
    *y = p.y - bounds.origin.y;
    return true;
}

static CFTypeRef attr(AXUIElementRef element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (!element || AXUIElementCopyAttributeValue(element,name,&value) != kAXErrorSuccess) return NULL;
    return value;
}

// Retain only the last identities for CFEqual. CFHash alone can collide.
static unsigned long identity(AXUIElementRef *saved, unsigned long *seq, AXUIElementRef current) {
    if (!*saved || !CFEqual(*saved,current)) {
        if (*saved) CFRelease(*saved);
        *saved=(AXUIElementRef)CFRetain(current);
        ++*seq;
    }
    return *seq;
}

void hg_focus(char *window, char *field, bool atPoint) {
    static AXUIElementRef lastWindow, lastControl, lastPoint;
    static unsigned long windowId, controlId, pointId, sequence;
    if (!AXIsProcessTrusted()) return;
    AXUIElementRef system = AXUIElementCreateSystemWide();
    if (!system) return;
    AXUIElementSetMessagingTimeout(system,0.3f);
    AXUIElementRef app=(AXUIElementRef)attr(system,kAXFocusedApplicationAttribute);
    AXUIElementRef front=(AXUIElementRef)attr(app,kAXFocusedWindowAttribute);
    AXUIElementRef target=NULL;
    pid_t pid=0, owner=0;
    if (app && front && AXUIElementGetPid(app,&pid)==kAXErrorSuccess) {
        snprintf(window,128,"%d:%lu:0:0",pid,identity(&lastWindow,&windowId,front));
        if (atPoint) {
            CGPoint p=pointer();
            AXUIElementCopyElementAtPosition(system,p.x,p.y,&target);
        } else target=(AXUIElementRef)attr(app,kAXFocusedUIElementAttribute);
        if (target && AXUIElementGetPid(target,&owner)==kAXErrorSuccess && pid==owner) {
            CFTypeRef role=attr(target,kAXRoleAttribute);
            CFTypeRef subrole=attr(target,kAXSubroleAttribute);
            CFTypeRef enabled=attr(target,kAXEnabledAttribute);
            CFTypeRef parent=attr(target,kAXWindowAttribute);
            if (role && parent && CFEqual(front,parent) && enabled==kCFBooleanTrue &&
                (!subrole || !CFEqual(subrole,kAXSecureTextFieldSubrole)) &&
                (!atPoint || CFEqual(role,kAXTextFieldRole) || CFEqual(role,kAXTextAreaRole))) {
                // A hit test must not change the current keyboard identity.
                // If a click moves focus, recognize the exact same AX element.
                unsigned long id = lastControl && CFEqual(lastControl,target) ? controlId :
                    lastPoint && CFEqual(lastPoint,target) ? pointId : ++sequence;
                AXUIElementRef *saved = atPoint ? &lastPoint : &lastControl;
                if (*saved) CFRelease(*saved);
                *saved=(AXUIElementRef)CFRetain(target);
                if (atPoint) pointId=id; else controlId=id;
                snprintf(field,256,"%d:%lu",pid,id);
            }
            if (role) CFRelease(role);
            if (subrole) CFRelease(subrole);
            if (enabled) CFRelease(enabled);
            if (parent) CFRelease(parent);
        }
    }
    if (target) CFRelease(target);
    if (front) CFRelease(front);
    if (app) CFRelease(app);
    CFRelease(system);
}
