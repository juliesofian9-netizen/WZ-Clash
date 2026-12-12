#pragma once
#ifdef __cplusplus
extern "C" {
#endif
int WZStart(const char *config,const char *home,int fd);
int WZValidate(const char *config,const char *home);
void WZStop(void);
int WZActive(void);
char *WZHttp(const char *request);
char *WZCrypt(const char *key,const char *text,int seal);
void WZFree(char *value);
#ifdef __cplusplus
}
#endif
