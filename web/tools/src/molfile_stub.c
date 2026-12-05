/* fpocket links VMD molfile plugins only for parm7/mmCIF input. The web build feeds PDB text only, so those entry points fail fast. */
#include "vmdplugin.h"
int molfile_parm7plugin_init(void) { return -1; }
int molfile_parm7plugin_register(void *v, vmdplugin_register_cb cb) { return -1; }
int molfile_parm7plugin_fini(void) { return 0; }
int molfile_pdbxplugin_init(void) { return -1; }
int molfile_pdbxplugin_register(void *v, vmdplugin_register_cb cb) { return -1; }
int molfile_pdbxplugin_fini(void) { return 0; }
int wd_system(const char *cmd) { return 0; } /* -Dsystem=wd_system: no shell exists; see build-fpocket.sh */
