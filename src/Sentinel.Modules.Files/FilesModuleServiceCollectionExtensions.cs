using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Sentinel.Abstractions;
namespace Sentinel.Modules.Files;

public static class FilesModuleServiceCollectionExtensions
{
    public static IServiceCollection AddFilesModule(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<FilesModuleOptions>(config.GetSection(FilesModuleOptions.SectionName));
        services.AddSingleton<IFileSystemSource, PhysicalFileSystemSource>();
        services.AddSingleton<ICapability, FileReportCapability>();
        return services;
    }
}
