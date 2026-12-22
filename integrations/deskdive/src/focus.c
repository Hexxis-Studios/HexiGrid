// X11 identifies the window. AT-SPI identifies the control without reading
// its contents. An absent or ambiguous accessibility target cannot accept text.
#include <atspi/atspi.h>
#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

static Display *display(void) {
    static Display *d;
    if (!d) d = XOpenDisplay(NULL);
    return d;
}

bool hg_cursor(int *x, int *y) {
    Display *d = display();
    Window root, child;
    int u,v;
    unsigned mask;
    return d && XQueryPointer(d, DefaultRootWindow(d), &root, &child, x,y,&u,&v,&mask);
}

static unsigned long owner(Display *d, Window w) {
    Atom atom = XInternAtom(d, "_NET_WM_PID", True), type;
    int format;
    unsigned long n, left;
    for (int depth = 0; atom && w > 1 && w != DefaultRootWindow(d) && depth < 16; ++depth) {
        unsigned char *data = NULL;
        if (XGetWindowProperty(d,w,atom,0,1,False,XA_CARDINAL,&type,&format,&n,&left,&data)==Success && data) {
            unsigned long id = n == 1 && format == 32 ? *(unsigned long *)data : 0;
            XFree(data);
            if (id) return id;
        }
        Window root,parent,*children = NULL;
        unsigned int count;
        if (!XQueryTree(d,w,&root,&parent,&children,&count)) break;
        if (children) XFree(children);
        w = parent;
    }
    return 0;
}

static bool lookup(AtspiAccessible *a, int depth, int *budget, bool point, char *out) {
    if (depth > 24 || --*budget < 0) return false;
    AtspiStateSet *s = atspi_accessible_get_state_set(a);
    if (!s) return false;
    bool focused = atspi_state_set_contains(s,ATSPI_STATE_FOCUSED);
    bool enabled = atspi_state_set_contains(s,ATSPI_STATE_ENABLED);
    bool editable = atspi_state_set_contains(s,ATSPI_STATE_EDITABLE);
    bool active = atspi_state_set_contains(s,ATSPI_STATE_ACTIVE);
    g_object_unref(s);
    AtspiRole role = atspi_accessible_get_role(a,NULL);
    if ((role==ATSPI_ROLE_FRAME || role==ATSPI_ROLE_DIALOG) && !active) return false;
    if (!point && focused && !enabled) return true;
    if ((!point && focused) || (point && editable && enabled)) {
        if (point) {
            int x,y;
            AtspiComponent *component = atspi_accessible_get_component_iface(a);
            if (!component) return false;
            bool hit = hg_cursor(&x,&y) && atspi_component_contains(component,x,y,ATSPI_COORD_TYPE_SCREEN,NULL);
            g_object_unref(component);
            if (!hit) return false;
        }
        AtspiObject *obj = ATSPI_OBJECT(a);
        if (role != ATSPI_ROLE_PASSWORD_TEXT && role != ATSPI_ROLE_INVALID && role != ATSPI_ROLE_UNKNOWN &&
            obj->app && obj->app->bus_name && obj->path) {
            if (snprintf(out,256,"%s:%s",obj->app->bus_name,obj->path)>=256) out[0]=0;
        }
        return true;
    }
    int count = atspi_accessible_get_child_count(a,NULL);
    for (int i=0; i<count && *budget>0; ++i) {
        AtspiAccessible *child=atspi_accessible_get_child_at_index(a,i,NULL);
        if (!child) { --*budget; continue; }
        bool found = lookup(child,depth+1,budget,point,out);
        g_object_unref(child);
        if (found) return true;
    }
    return false;
}

void hg_focus(char *window, char *field, bool point) {
    Display *d = display();
    Window w;
    int revert;
    if (!d || !XGetInputFocus(d,&w,&revert) || w<=1 || w==DefaultRootWindow(d)) return;
    unsigned long pid = owner(d,w);
    snprintf(window,128,"%lu:%lu:0:0",pid,w);
    if (!pid) return;
    static bool ready;
    if (!ready) {
        if (atspi_init()!=0) return;
        atspi_set_timeout(180,300);
        ready=true;
    }
    while (g_main_context_iteration(NULL,FALSE)) {}
    AtspiAccessible *root = atspi_get_desktop(0);
    if (!root) return;
    int n = atspi_accessible_get_child_count(root,NULL);
    for (int i=0;i<n && i<128;++i) {
        AtspiAccessible *app=atspi_accessible_get_child_at_index(root,i,NULL);
        if (!app) continue;
        bool match=atspi_accessible_get_process_id(app,NULL)==pid;
        if (match) {
            int budget=256;
            lookup(app,0,&budget,point,field);
        }
        g_object_unref(app);
        if (match) break;
    }
    g_object_unref(root);
    Window final;
    if (!XGetInputFocus(d,&final,&revert) || final != w) window[0]=field[0]=0;
}
