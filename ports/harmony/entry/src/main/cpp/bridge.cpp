#include "napi/native_api.h"
#include "WZEngine.h"
#include <string>
#include <vector>
#include <memory>
#include <unistd.h>
struct Job {
    std::string action, input, home, output;
    int32_t fd = 0;
    bool ok = false;
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;
};
static std::string readString(napi_env env,napi_value value){
    size_t length=0;
    napi_get_value_string_utf8(env,value,nullptr,0,&length);
    std::vector<char> bytes(length+1);
    napi_get_value_string_utf8(env,value,bytes.data(),bytes.size(),&length);
    return std::string(bytes.data(),length);
}
static void run(napi_env env,void *data){
    auto &j=*static_cast<Job*>(data);
    char *out=nullptr;
    if(j.action=="start"){
        int fd=j.fd>0?dup(j.fd):0;
        if(fd>=0)j.ok=WZStart(j.input.c_str(),j.home.c_str(),fd)==0;
    }else if(j.action=="stop"){WZStop();j.ok=true;}
    else if(j.action=="validate")j.ok=WZValidate(j.input.c_str(),j.home.c_str())==0;
    else if(j.action=="http")out=WZHttp(j.input.c_str());
    else if(j.action=="seal"||j.action=="unseal")out=WZCrypt(j.home.c_str(),j.input.c_str(),j.action=="seal");
    if(out){j.ok=true;j.output=out;WZFree(out);}
}
static void finish(napi_env env,napi_status status,void *data){
    std::unique_ptr<Job> job(static_cast<Job*>(data));
    napi_value value;
    if(status==napi_ok&&job->ok){
        napi_create_string_utf8(env,job->output.data(),job->output.size(),&value);
        napi_resolve_deferred(env,job->deferred,value);
    }else{
        napi_create_string_utf8(env,"WZ operation failed",NAPI_AUTO_LENGTH,&value);
        napi_reject_deferred(env,job->deferred,value);
    }
    napi_delete_async_work(env,job->work);
}
static napi_value call(napi_env env,napi_callback_info info){
    size_t count=4;napi_value args[4],promise;
    napi_get_cb_info(env,info,&count,args,nullptr,nullptr);
    if(count!=4){napi_throw_type_error(env,nullptr,"Invalid arguments");return nullptr;}
    auto job=std::make_unique<Job>();
    job->action=readString(env,args[0]);job->input=readString(env,args[1]);job->home=readString(env,args[2]);
    napi_get_value_int32(env,args[3],&job->fd);
    napi_create_promise(env,&job->deferred,&promise);
    if(napi_create_async_work(env,nullptr,args[0],run,finish,job.get(),&job->work)!=napi_ok||
       napi_queue_async_work(env,job->work)!=napi_ok){napi_throw_error(env,nullptr,"Cannot schedule task");return nullptr;}
    job.release();return promise;
}
static napi_value init(napi_env env,napi_value exports){
    napi_property_descriptor p={"call",nullptr,call,nullptr,nullptr,nullptr,napi_default,nullptr};
    napi_define_properties(env,exports,1,&p);return exports;
}
static napi_module module={1,0,nullptr,init,"wzbridge",nullptr,{nullptr}};
extern "C" __attribute__((constructor)) void RegisterWZ(){napi_module_register(&module);}
